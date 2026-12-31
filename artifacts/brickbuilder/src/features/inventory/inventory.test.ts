import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseInventory } from "./import";
import { allocatedCounts, inventorySpreadCandidates, MAX_INVENTORY_SPREAD_UNITS, replaceInventory, validateInventory } from "./accounting";
import { MAX_LIST_BYTES, type InventoryChoice } from "./types";
import { createEmptyDocument, normalizeDocument } from "../editor/model";
import { editImported, moveImported, placeInventoryBatch, placeInventoryPart, placePreparedPart, recolorImported, rotateImported, type PreparedPart } from "../editor/ldraw-editing";
import { commit, createHistory, redo, undo } from "../editor/history";
import { parseLDraw } from "../formats/ldraw/parser";
import { exportInternal, importInternal } from "../formats/internal/adapter";
import { builderDatabase, createImportedProject, loadCurrentProject, loadProject, saveProject } from "@/storage/database";
import { resolveInventory } from "../catalog/inventory-resolution";
import { decodeCatalog } from "../catalog/data";
import { existsSync, readFileSync } from "node:fs";
import { brickBounds } from "../editor/brick-transform";
import { stackingBounds } from "../engine/stacking";

const csv = "part_id,color_id,quantity\n3001,5,2\n3001,5,1\n3001,7,1";
const xml = (items: string) => `<?xml version="1.0"?><INVENTORY>${items}</INVENTORY>`;
const item = (quantity = "2", extra = "", type = "P") => `<ITEM><ITEMTYPE>${type}</ITEMTYPE><ITEMID>3001</ITEMID><COLOR>5</COLOR><QTY>${quantity}</QTY>${extra}</ITEM>`;
function fixture() {
  const inventory = parseInventory("part_id,color_id,quantity\n3001,5,1\n3001,7,2", "synthetic.csv");
  const imported = {
    version: 1 as const, format: "ldr" as const, sourceName: "synthetic.ldr",
    sourceText: "0 Self-authored geometry\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 test.dat",
    originalBytes: [1, 2, 3], ...parseLDraw("1 4 0 0 0 1 0 0 0 1 0 0 0 1 test.dat"),
    resources: { "parts/test.dat": { path: "parts/test.dat", author: "Synthetic fixture author", license: "CC0-1.0" as const,
      sourceUrl: "https://example.invalid", content: "0 Self-authored surface\n3 16 0 0 0 20 0 0 0 20 0\n" } },
    legalDocuments: [],
  };
  imported.instances[0].part.status = "resolved";
  const prepared: PreparedPart = { model: imported, bottom: -1, part: {
    id: "synthetic", ldrawId: "test", name: "Synthetic part", packageId: "synthetic",
    category: "", keywords: [], file: "parts/test.dat",
  } };
  const document = { ...createEmptyDocument(), inventory };
  const choice: InventoryChoice = { listId: inventory.id, rowId: inventory.rows[0].id, ldrawId: "test", colorCode: "4" };
  return { document, prepared, choice };
}
const position = { x: 0, y: 0, z: 0 };
afterEach(async () => { await builderDatabase.delete(); });

describe("bounded inventory imports", () => {
  it("aggregates only exact source part/color combinations and retains source metadata", () => {
    const list = parseInventory(csv, "list.csv");
    expect(list.rows.map(r => [r.partId, r.colorId, r.quantity, r.sourceRows])).toEqual([
      ["3001", "5", 3, [1, 2]], ["3001", "7", 1, [3]],
    ]);
    const parsed = parseInventory(xml(item("2", "<REMARKS>My &amp; your stock</REMARKS>") + item("3")), "list.xml");
    expect(parsed.rows[0]).toMatchObject({ quantity: 5, sourceRows: [1, 2] });
    expect(parsed.rows[0].metadata[0].REMARKS).toBe("My & your stock");
  });
  it("supports wanted-list MINQTY and exposes unsupported non-part rows", () => {
    const parsed = parseInventory(xml(item().replace("<QTY>2</QTY>", "<MINQTY>2</MINQTY>") + item("1", "", "S")), "wanted.xml");
    expect(parsed.rows.map(r => [r.itemType, r.quantity])).toEqual([["P", 2], ["S", 1]]);
  });
  it.each(["0", "-1", "1.5", "1e3", "100001", "999999999999999999", "NaN", ""])("rejects invalid quantity %s without mutating the current project", value => {
    const { document } = fixture(), before = JSON.stringify(document);
    expect(() => parseInventory(xml(item(value)), "bad.xml")).toThrow();
    expect(JSON.stringify(document)).toBe(before);
  });
  it.each([
    "<INVENTORY><ITEM></INVENTORY>", "<OTHER/>", "<INVENTORY/>",
    '<!DOCTYPE INVENTORY [<!ENTITY x SYSTEM "file:///etc/passwd">]><INVENTORY/>',
    '<!DOCTYPE INVENTORY [<!ENTITY a "expanded">]><INVENTORY/>',
    xml(item("2", "<QTY>3</QTY>")), xml(item("2", "<MINQTY>3</MINQTY>")),
    xml(item("2", "<ITEMID>other</ITEMID>")), xml(item("2", "<COLOR><nested>5</nested></COLOR>")),
  ])("rejects malformed or unsafe XML", text => {
    expect(() => parseInventory(text, "bad.xml")).toThrow();
  });
  it("rejects oversized input, rows, duplicate totals, unknown formats and malformed CSV", () => {
    expect(() => parseInventory("x".repeat(MAX_LIST_BYTES + 1), "bad.xml")).toThrow("2 MiB");
    expect(() => parseInventory(xml(item("100000") + item("1")), "bad.xml")).toThrow("zusammengefasste");
    expect(() => parseInventory(xml(item().repeat(5001)), "bad.xml")).toThrow("5000");
    for (const text of ["part,color,quantity\n3001,5,2", 'part_id,color_id,quantity\n"3001,5,2', 'part_id,color_id,quantity\n3001,5,"2"junk', "part_id,color_id,quantity\n3001,5,2,3"]) {
      expect(() => parseInventory(text, "bad.csv")).toThrow();
    }
    expect(() => parseInventory(csv, "list.txt")).toThrow("dokumentierte CSV");
    expect(parseInventory('\uFEFFpart_id,color_id,quantity\r\n"3001","5","2"\r\n', "quoted.csv").rows[0].quantity).toBe(2);
  });
  it("rejects a near-limit malformed stop-node payload within a bounded process", () => {
    const worker = fileURLToPath(new URL("../malformed-xml-import-worker.ts", import.meta.url));
    const packageRoot = fileURLToPath(new URL("../../../", import.meta.url));
    const tsx = fileURLToPath(new URL("../../../node_modules/.bin/tsx", import.meta.url));
    const result = spawnSync(tsx, [worker, "inventory"], {
      cwd: packageRoot, timeout: 5000, maxBuffer: 16 * 1024,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr.toString() || result.stdout.toString()).toBe(0);
  }, 15000);
});

describe("durable stock allocations", () => {
  it("preflights remaining rows without guessing ambiguous, unsupported, or unknown mappings", () => {
    const document = { ...createEmptyDocument(), inventory: parseInventory(
      "part_id,color_id,quantity\n3001,5,3\n3002,5,2\n3003,5,1\n3004,5,1\n3005,5,1", "preflight.csv",
    ) };
    const { prepared } = fixture();
    const firstChoice = { listId: document.inventory!.id, rowId: document.inventory!.rows[0].id, ldrawId: "test", colorCode: "4" };
    const occupied = placeInventoryPart(document, prepared, position, firstChoice);
    const rows = document.inventory!.rows;
    const resolutions = {
      [rows[0].id]: { parts: [{ ldrawId: "test", name: "Test" }], colors: [{ ldrawCode: "4", name: "Red", hex: "#B40000" }] },
      [rows[1].id]: { parts: [{ ldrawId: "a", name: "A" }, { ldrawId: "b", name: "B" }], colors: [{ ldrawCode: "4", name: "Red", hex: "#B40000" }] },
      [rows[2].id]: { parts: [], colors: [{ ldrawCode: "4", name: "Red", hex: "#B40000" }] },
      [rows[3].id]: { parts: [{ ldrawId: "test", name: "Test" }], colors: [
        { ldrawCode: "4", name: "Red", hex: "#B40000" }, { ldrawCode: "1", name: "Blue", hex: "#1E5AA8" },
      ] },
      [rows[4].id]: { parts: [{ ldrawId: "test", name: "Test" }], colors: [] },
    };
    const candidates = inventorySpreadCandidates(occupied, resolutions, {});
    expect(candidates.map(candidate => [candidate.quantity, candidate.issue])).toEqual([
      [2, undefined], [2, `BL 3002: mehrdeutiges Teil braucht eine Auswahl.`],
      [1, `BL 3003: kein belegtes LDraw-Teil.`],
      [1, `BL 3004, Farbe 5: mehrdeutige Farbe braucht eine Auswahl.`],
      [1, `BL 3005, Farbe 5: keine belegte LDraw-Farbe.`],
    ]);
    const selected = inventorySpreadCandidates(occupied, resolutions, {
      [rows[1].id]: { ldrawId: "b" }, [rows[3].id]: { colorCode: "1" },
    });
    expect(selected[1].choice).toEqual({ listId: occupied.inventory!.id, rowId: rows[1].id, ldrawId: "b", colorCode: "4" });
    expect(selected[3].choice?.colorCode).toBe("1");
    occupied.inventory!.rows[2].itemType = "S";
    expect(inventorySpreadCandidates(occupied, resolutions, {})[2].issue).toContain("kein Einzelteil");
  });
  it("places a complete batch in separated slots and undo/redo restores all allocations together", () => {
    const { prepared, choice } = fixture();
    const document = { ...createEmptyDocument(), inventory: parseInventory(
      "part_id,color_id,quantity\n3001,5,3", "batch.csv",
    ), bricks: [{ id: "legacy", type: "brick-2x4" as const, color: "#B40000", x: 0, y: 0, z: 0, rotation: 0 }] };
    const rowId = document.inventory.rows[0].id;
    const request = { choice: { ...choice, listId: document.inventory.id, rowId }, quantity: 3 };
    let history = createHistory(document);
    history = commit(history, placeInventoryBatch(history.document, [request], new Map([["test", prepared]])));
    const instances = history.document.imported!.instances;
    expect(instances).toHaveLength(3);
    expect(instances.map(instance => instance.allocation)).toEqual(Array.from({ length: 3 }, () => ({ listId: document.inventory.id, rowId })));
    expect(allocatedCounts(history.document).get(rowId)).toBe(3);
    const boxes = [...stackingBounds(history.document.imported!).values()];
    const legacy = brickBounds(document.bricks[0]);
    for (const box of boxes) {
      expect(box.min.x).toBeGreaterThanOrEqual(legacy.max.x + 0.5 - 1e-7);
      for (const other of boxes) {
        if (other === box) continue;
        expect(box.max.x <= other.min.x + 1e-7 || other.max.x <= box.min.x + 1e-7 ||
          box.max.z <= other.min.z + 1e-7 || other.max.z <= box.min.z + 1e-7).toBe(true);
      }
    }
    history = undo(history);
    expect(history.document.imported).toBeUndefined();
    expect(allocatedCounts(history.document).size).toBe(0);
    history = redo(history);
    expect(history.document.imported!.instances).toHaveLength(3);
    expect(allocatedCounts(history.document).get(rowId)).toBe(3);
  });
  it("does not mutate the source document when batch preparation or stock validation fails", () => {
    const { document, prepared, choice } = fixture();
    const before = JSON.stringify(document);
    expect(() => placeInventoryBatch(document, [{ choice, quantity: 1 }], new Map())).toThrow("Geometrie");
    expect(JSON.stringify(document)).toBe(before);
    expect(() => placeInventoryBatch(document, [{ choice, quantity: MAX_INVENTORY_SPREAD_UNITS + 1 }], new Map([["test", prepared]])))
      .toThrow(`höchstens ${MAX_INVENTORY_SPREAD_UNITS}`);
    expect(JSON.stringify(document)).toBe(before);
    const overdraw = { ...choice, rowId: document.inventory!.rows[1].id };
    expect(() => placeInventoryBatch(document, [{ choice: overdraw, quantity: 3 }], new Map([["test", prepared]]))).toThrow("Bestand");
    expect(JSON.stringify(document)).toBe(before);
  });
  it("atomically exhausts a row even with repeated placement and stale choices", () => {
    const { document, prepared, choice } = fixture();
    const first = placeInventoryPart(document, prepared, position, choice);
    expect(allocatedCounts(first).get(choice.rowId)).toBe(1);
    for (let i = 0; i < 20; i++) expect(() => placeInventoryPart(first, prepared, position, choice)).toThrow("aufgebraucht");
    expect(allocatedCounts(document).size).toBe(0);
    const free = placePreparedPart(first, prepared, position, "#1E5AA8", "1");
    expect(free.imported!.instances).toHaveLength(2);
    expect(free.imported!.instances[1].allocation).toBeUndefined();
    expect(allocatedCounts(free).get(choice.rowId)).toBe(1);
    const blue = placeInventoryPart(free, prepared, position, { ...choice, rowId: document.inventory.rows[1].id, colorCode: "1" });
    expect([...allocatedCounts(blue).values()]).toEqual([1, 1]);
  });
  it("reserves original units through move/rotate/recolor; delete and history restore exact stock", () => {
    const { document, prepared, choice } = fixture();
    let history = createHistory(document);
    history = commit(history, placeInventoryPart(history.document, prepared, position, choice));
    const id = history.document.imported!.instances[0].id;
    history = commit(history, moveImported(history.document, id, { x: 2, y: 1, z: 3 }));
    history = commit(history, rotateImported(history.document, id));
    history = commit(history, recolorImported(history.document, id, "#1E5AA8", "1"));
    expect(allocatedCounts(history.document).get(choice.rowId)).toBe(1);
    expect(history.document.imported!.instances[0].allocation).toEqual({ listId: choice.listId, rowId: choice.rowId });
    history = commit(history, editImported(history.document, id, () => null));
    expect(allocatedCounts(history.document).size).toBe(0);
    history = undo(history); expect(allocatedCounts(history.document).get(choice.rowId)).toBe(1);
    history = redo(history); expect(allocatedCounts(history.document).size).toBe(0);
    for (let i = 0; i < 5; i++) history = undo(history);
    expect(history.document).toBe(document);
    for (let i = 0; i < 4; i++) history = redo(history);
    expect(history.document.imported!.instances[0].colorCode).toBe("1");
    expect(allocatedCounts(history.document).get(choice.rowId)).toBe(1);
  });
  it("charges nothing for failed placement, invalid color or stale list and separates conflicting geometry", () => {
    const { document, prepared, choice } = fixture();
    const original = JSON.stringify(document);
    expect(() => placeInventoryPart(document, prepared, { ...position, x: NaN }, choice)).toThrow();
    expect(() => placeInventoryPart(document, prepared, position, { ...choice, listId: "old" })).toThrow("gültig");
    expect(() => placeInventoryPart(document, prepared, position, { ...choice, colorCode: "16" })).toThrow("Farbe");
    expect(() => placeInventoryPart(document, prepared, position, { ...choice, ldrawId: "guessed" })).toThrow("Geometrie");
    const placed = placeInventoryPart(document, prepared, position, choice);
    const conflict = { ...prepared, model: structuredClone(prepared.model) };
    conflict.model.resources["parts/test.dat"].content = "0 Alternate catalog source\n3 16 0 0 0 20 0 0 0 20 0\n";
    const separated = placePreparedPart(placed, conflict, position, "#B40000", "4");
    const added = separated.imported!.instances[1];
    expect(added.reference).toMatch(/^p\/bb-[a-f0-9]{8}-test\.dat$/);
    expect(separated.imported!.resources["parts/test.dat"].content).toBe(prepared.model.resources["parts/test.dat"].content);
    expect(separated.imported!.resources[added.reference].content).toContain("Alternate catalog source");
    expect(JSON.stringify(document)).toBe(original);
    expect(allocatedCounts(placed).get(choice.rowId)).toBe(1);
    expect(allocatedCounts(separated).get(choice.rowId)).toBe(1);
  });
  it("blocks replacement with allocations and rejects corrupted backups rather than replenishing stock", () => {
    const { document, prepared, choice } = fixture();
    const placed = placeInventoryPart(document, prepared, position, choice);
    expect(() => replaceInventory(placed, parseInventory(csv, "new.csv"))).toThrow("erst ersetzt");
    const deleted = editImported(placed, placed.imported!.instances[0].id, () => null);
    const replaced = replaceInventory(deleted, parseInventory(csv, "new.csv"));
    expect(replaced.inventory!.id).not.toBe(document.inventory.id);
    expect(() => placeInventoryPart(replaced, prepared, position, choice)).toThrow("gültig");
    for (const mutate of [
      (d: typeof placed) => { d.inventory = undefined; },
      (d: typeof placed) => { d.imported!.instances[0].allocation!.rowId = "unknown"; },
      (d: typeof placed) => { d.imported!.instances.push({ ...d.imported!.instances[0], id: "second" }); },
      (d: typeof placed) => { d.inventory!.rows.push(d.inventory!.rows[0]); },
      (d: typeof placed) => { d.imported!.instances.push(d.imported!.instances[0]); },
    ]) {
      const bad = structuredClone(placed); mutate(bad);
      expect(() => importInternal(exportInternal(bad))).toThrow();
      expect(() => normalizeDocument(bad)).toThrow();
    }
  });
  it("preserves inventory, edits, original sources, allocation links and legacy compatibility offline", async () => {
    await builderDatabase.open();
    const { document, prepared, choice } = fixture();
    const placed = placeInventoryPart(document, prepared, position, choice);
    const id = placed.imported!.instances[0].id;
    const edited = recolorImported(placed, id, "#1E5AA8", "1");
    await saveProject(edited);
    await saveProject(createEmptyDocument("Other project"));
    const reopened = normalizeDocument((await loadProject(edited.id))!);
    expect(reopened.inventory).toEqual(edited.inventory);
    expect(reopened.imported!.instances[0].allocation).toEqual(edited.imported!.instances[0].allocation);
    const backup = importInternal(exportInternal(reopened));
    expect(backup.inventory).toEqual(edited.inventory);
    expect(allocatedCounts(backup).get(choice.rowId)).toBe(1);
    expect([...backup.imported!.originalBytes]).toEqual([...edited.imported!.originalBytes]);
    expect(backup.imported!.sourceText).toBe(edited.imported!.sourceText);
    expect(backup.imported!.instances[0].colorCode).toBe("1");
    await createImportedProject(reopened, backup);
    expect((await loadCurrentProject())!.inventory).toEqual(edited.inventory);
    validateInventory((await loadProject(backup.id))!);
    expect(normalizeDocument(createEmptyDocument()).inventory).toBeUndefined();
    const legacy = { ...createEmptyDocument(), imported: prepared.model };
    expect(allocatedCounts(legacy).size).toBe(0);
  });
});

describe("existing complete catalog reverse resolution", () => {
  it("honors BL import and LD export flags, aliases, ambiguity and unsupported types", () => {
    const data = {
      schema: 1 as const, version: "synthetic", attribution: "", sources: {}, colors: [["red", "Red", "ff0000", "False"]],
      parts: [["rb", "Real part"], ["rb2", "Variant"]],
      part_mappings: [
        ["rb", "BL", "3001", "False", "True"], ["rb", "BL", "alias", "False", "True"],
        ["rb", "LD", "real.dat", "True", "False"], ["rb", "LD", "not-exportable", "False", "True"],
        ["rb2", "BL", "3001", "False", "True"], ["rb2", "LD", "variant", "True", "True"],
        ["rb2", "BL", "output-only", "True", "False"],
      ],
      color_mappings: [
        ["red", "BL", "5", '["Red"]', "False", "True"], ["red", "LD", "4", '["Red"]', "True", "False"],
        ["red", "LD", "bad", '["Bad"]', "False", "True"],
      ],
    };
    const inventory = parseInventory("part_id,color_id,quantity\n3001,5,1\nalias,5,1\noutput-only,5,1\nunknown,99,2", "test.csv");
    const resolved = resolveInventory(data, inventory).resolutions;
    expect(resolved["row-1"].parts.map(p => p.ldrawId)).toEqual(["real", "variant"]);
    expect(resolved["row-2"].parts.map(p => p.ldrawId)).toEqual(["real"]);
    expect(resolved["row-1"].colors.map(c => c.ldrawCode)).toEqual(["4"]);
    expect(resolved["row-3"].parts).toEqual([]);
    expect(resolved["row-4"]).toEqual({ parts: [], colors: [] });
    inventory.rows[0].itemType = "S";
    expect(resolveInventory(data, inventory).resolutions["row-1"]).toEqual({ parts: [], colors: [] });
  });
  const catalogPath = new URL("../../../../../generated-artifacts/catalog-sources/catalog.bin", import.meta.url);
  it.skipIf(!existsSync(catalogPath))("resolves a standard brick and each source color through the approved complete catalog", () => {
    const data = decodeCatalog(new Uint8Array(readFileSync(catalogPath)));
    const preview = resolveInventory(data, parseInventory(csv, "synthetic.csv"));
    expect(preview.resolutions["row-1"].parts.some(p => p.ldrawId === "3001")).toBe(true);
    expect(preview.resolutions["row-1"].colors.some(c => c.ldrawCode === "4")).toBe(true);
    expect(preview.resolutions["row-3"].colors.some(c => c.ldrawCode === "1")).toBe(true);
  });
});
