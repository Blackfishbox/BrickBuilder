import { Matrix4 } from "three";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ImportedModel } from "../formats/types";
import { createEmptyDocument, type Brick } from "../editor/model";
import { constructionTransform } from "../connections/engine";
import { affine, matrix4, describeConnections } from "../connections/description";
import { parseLDraw } from "../formats/ldraw/parser";
import { connectionFixture, partLine } from "../connections/fixtures";
import { nativeBrickLinks } from "../connections/connected-move";
import { attachInsertionWarnings, generateAutomaticInstructionSteps } from "./auto-generate";
import { hasClearInsertionPath } from "./insertion-path";
import { readZip, writeZip } from "../formats/zip";
import { exportIO } from "../formats/io/export";
import { sourceInstructionPlan } from "./model";
import { readStudioInstructions } from "./studio";

const plateLibrary = JSON.parse(readFileSync(
  new URL("../../../public/parts/ldraw-plates-2026-10-31.json", import.meta.url),
  "utf8",
)) as { files: { path: string; content: string }[] };
const brickLibrary = JSON.parse(readFileSync(
  new URL("../../../public/parts/ldraw-bricks-2026-10-31.json", import.meta.url),
  "utf8",
)) as { files: { path: string; content: string }[] };
const supportGeometry = readFileSync(new URL("../connections/fixtures/3795.dat", import.meta.url), "utf8");
const brick = (id: string, type: Brick["type"], y: number, x = 0): Brick => ({
  id, type, color: "#ff0000", x, y, z: 0, rotation: 0,
});

function repeatedNestedMountDocument(blockMount = false) {
  const document = createEmptyDocument();
  const model = connectionFixture([
    "0 FILE main.ldr",
    ...(blockMount ? [partLine("3001", 0, 0, -30), "0 STEP"] : []),
    partLine("3705", 0, 10, 0, "0 0 -1 0 1 0 1 0 0"), "0 STEP",
    "1 16 0 0 -20 1 0 0 0 1 0 0 0 1 module.ldr", "0 STEP",
    "1 16 0 0 20 1 0 0 0 1 0 0 0 1 module.ldr", "0 STEP",
    "0 FILE module.ldr",
    partLine("3700", 0, 0, -10), "0 STEP",
    partLine("3023b", 0, -8, -10), "0 STEP",
    partLine("3700", 0, 0, 10), "0 STEP",
    partLine("3001", 0, -32), "0 STEP",
  ].join("\n"));
  document.imported = model;
  return { document, model };
}

describe("automatic instruction sequencing", () => {
  it("keeps a blocked mount warning on its moved step and retains the module sequence", async () => {
    const { document, model } = repeatedNestedMountDocument(true);
    const mount = model.instances.find(instance =>
      instance.reference === "3700.dat" && instance.sourceOccurrence?.length === 2 &&
      instance.sourceOccurrence[1] === 0)!;
    const result = await generateAutomaticInstructionSteps(document);

    const sourceStep = sourceInstructionPlan(model).steps.findIndex(step => step.partIds.includes(mount.id));
    const generatedStep = result.steps.findIndex(step => step.partIds.includes(mount.id));
    const generatedPartIds = result.steps.flatMap(step => step.partIds);
    expect(generatedStep).toBeLessThan(sourceStep);
    expect(result.steps[generatedStep].partIds).toContain(mount.id);
    expect(result.fallbackPartIds).toContain(mount.id);
    expect(generatedPartIds.toSorted()).toEqual(model.instances.map(instance => instance.id).toSorted());

    const modulePrefixes = [...new Set(model.instances
      .map(instance => instance.sourceOccurrence)
      .filter((path): path is number[] => path?.length === 2)
      .map(path => path[0]))];
    for (const prefix of modulePrefixes) {
      const moduleIds = model.instances
        .filter(instance => instance.sourceOccurrence?.[0] === prefix)
        .sort((a, b) => a.sourceOccurrence![1] - b.sourceOccurrence![1])
        .map(instance => instance.id);
      const positions = moduleIds.map(id => result.steps.findIndex(step => step.partIds.includes(id)));
      expect(positions.every((position, index) => index === 0 || position > positions[index - 1])).toBe(true);
    }
  });

  it("does not warn on a clear nested mount after sequence reordering", async () => {
    const { document, model } = repeatedNestedMountDocument();
    const mounts = model.instances.filter(instance =>
      instance.reference === "3700.dat" && instance.sourceOccurrence?.length === 2);
    const result = await generateAutomaticInstructionSteps(document);
    const ids = new Set(result.fallbackPartIds);

    expect(mounts.length).toBeGreaterThan(0);
    expect(mounts.every(mount => !ids.has(mount.id))).toBe(true);
    expect(mounts.every(mount => !result.insertionWarningPartIds?.includes(mount.id))).toBe(true);
    const warnedSteps = attachInsertionWarnings(result.steps, result.insertionWarningPartIds ?? []);
    expect(warnedSteps.every(step => mounts.every(mount =>
      !step.insertionWarningPartIds?.includes(mount.id)))).toBe(true);
  });

  it("keeps every repeated deep branch occurrence exactly once in generated steps", async () => {
    const document = createEmptyDocument();
    const model = connectionFixture([
      "0 FILE main.ldr",
      "1 16 0 0 -40 1 0 0 0 1 0 0 0 1 outer.ldr", "0 STEP",
      "1 16 0 0 40 1 0 0 0 1 0 0 0 1 outer.ldr", "0 STEP",
      "0 FILE outer.ldr",
      "1 16 0 0 -20 1 0 0 0 1 0 0 0 1 branch.ldr", "0 STEP",
      "1 16 0 0 20 1 0 0 0 1 0 0 0 1 branch.ldr", "0 STEP",
      "0 FILE branch.ldr",
      partLine("3001"), "0 STEP",
      partLine("3004", 240), "0 STEP",
    ].join("\n"));
    document.imported = model;

    const occurrences = new Map<string, string[]>();
    for (const instance of model.instances) {
      const path = instance.sourceOccurrence!;
      expect(path).toHaveLength(3);
      const key = path.slice(0, 2).join("/");
      occurrences.set(key, [...(occurrences.get(key) ?? []), instance.id]);
    }
    expect(occurrences.size).toBe(4);
    expect([...occurrences.values()].every(ids => ids.length === 2)).toBe(true);

    const result = await generateAutomaticInstructionSteps(document);
    const generatedIds = result.steps.flatMap(step => step.partIds);
    expect(generatedIds.toSorted()).toEqual(model.instances.map(instance => instance.id).toSorted());
    expect(new Set(generatedIds).size).toBe(model.instances.length);
  });

  it("keeps uncertain insertion parts identified on their generated step", async () => {
    const { document, model } = repeatedNestedMountDocument(true);
    const mount = model.instances.find(instance =>
      instance.reference === "3700.dat" && instance.sourceOccurrence?.length === 2 &&
      instance.sourceOccurrence[1] === 0)!;
    const result = await generateAutomaticInstructionSteps(document);
    const steps = attachInsertionWarnings(result.steps, result.insertionWarningPartIds ?? []);
    const warnedStep = steps.find(step => step.partIds.includes(mount.id));

    expect(result.fallbackPartIds).toContain(mount.id);
    expect(warnedStep?.insertionWarningPartIds).toContain(mount.id);
    expect(steps.some(step => step.insertionWarningPartIds?.includes(mount.id))).toBe(true);
  });

  it("does not attach insertion warnings when no parts are uncertain", () => {
    const steps = attachInsertionWarnings([
      { id: "step-1", title: "Step 1", notes: "", partIds: ["clear-part"] },
    ], []);
    expect(steps[0]).not.toHaveProperty("insertionWarningPartIds");
  });

  it("puts confirmed native support bricks before the parts resting on them", async () => {
    const document = createEmptyDocument();
    document.bricks = [
      brick("top", "brick-1x2", 2.4),
      brick("middle", "brick-2x2", 1.2),
      brick("base", "brick-2x4", 0),
    ];
    const result = await generateAutomaticInstructionSteps(document);
    expect(result.steps.map(step => step.partIds)).toEqual([["base"], ["middle"], ["top"]]);
    expect(result.unconnectedPartIds).toEqual([]);
    expect(result.fallbackPartIds).toEqual([]);
  });

  it("attaches a suspended brick only after building its overhead support", async () => {
    const document = createEmptyDocument();
    document.bricks = [
      brick("hanging", "brick-2x2", 1.2, 1),
      brick("bridge", "brick-2x4", 2.4),
      brick("column", "brick-2x2", 1.2, -1),
      brick("foot", "brick-2x2", 0, -1),
    ];
    document.bricks[1].rotation = 90;
    const result = await generateAutomaticInstructionSteps(document);
    expect(result.steps.map(step => step.partIds)).toEqual([["foot"], ["column"], ["bridge"], ["hanging"]]);
    expect(result.fallbackPartIds).toEqual([]);
  });

  it("keeps independent ground supports together before spanning them", async () => {
    const document = createEmptyDocument();
    document.bricks = [brick("right", "brick-2x2", 0, 1), brick("left", "brick-2x2", 0, -1),
      { ...brick("span", "brick-2x4", 1.2), rotation: 90 }];
    const result = await generateAutomaticInstructionSteps(document);
    expect(result.steps.map(step => step.partIds)).toEqual([["left", "right"], ["span"]]);
    expect(result.fallbackPartIds).toEqual([]);
  });

  it("inserts a collared pin into one receiver before closing the other side", async () => {
    const document = createEmptyDocument();
    document.imported = connectionFixture([
      partLine("2780", 0, 10, 10, "0 0 -1 0 1 0 1 0 0"),
      partLine("3700"), partLine("3700", 0, 0, 20),
    ].join("\n"));
    const [pin, first, second] = document.imported.instances;
    const result = await generateAutomaticInstructionSteps(document);
    const ids = result.steps.map(step => step.partIds);
    expect(ids).toHaveLength(3);
    expect(ids[1]).toEqual([pin.id]);
    expect([ids[0][0], ids[2][0]].sort()).toEqual([first.id, second.id].sort());
  });

  it.each([0, 0.72, Math.PI])("threads a shaft without trapping the inner receivers at rotation %s", async angle => {
    const document = createEmptyDocument();
    const model = connectionFixture([
      partLine("3700", 0, 0, 30), partLine("3700", 0, 0, -30),
      partLine("3705", 0, 10, 0, "0 0 -1 0 1 0 1 0 0"),
      partLine("3700", 0, 0, -10), partLine("3700", 0, 0, 10),
    ].join("\n"));
    const transform = new Matrix4().makeRotationX(angle).setPosition(10, -40, 22);
    for (const instance of model.instances) instance.matrix = affine(transform.clone().multiply(matrix4(instance.matrix)));
    document.imported = model;
    const [right, left, shaft, innerLeft, innerRight] = model.instances;
    const { steps } = await generateAutomaticInstructionSteps(document);
    const order = steps.flatMap(step => step.partIds);
    expect(order).toHaveLength(5);
    expect(new Set(order)).toEqual(new Set([right.id, left.id, shaft.id, innerLeft.id, innerRight.id]));
    expect(order.at(-1)).toBe(shaft.id);
    expect(steps.at(-1)!.partIds).toContain(shaft.id);
  });

  it("places a shaft-mounted brick before closing both axle ends", async () => {
    const model = connectionFixture([
      partLine("3700", 0, 0, -30), partLine("3700", 0, 0, 30),
      partLine("3705", 0, 10, 0, "0 0 -1 0 1 0 1 0 0"),
      partLine("3700"),
    ].join("\n"));
    const transform = new Matrix4().makeRotationX(0.72).setPosition(10, -40, 22);
    for (const instance of model.instances) instance.matrix = affine(transform.clone().multiply(matrix4(instance.matrix)));
    const document = createEmptyDocument();
    document.imported = model;

    const result = await generateAutomaticInstructionSteps(document);
    const order = result.steps.flatMap(step => step.partIds);
    const [endA, endB, shaft, mountedBrick] = model.instances;
    expect(order).toHaveLength(4);
    expect(order.at(-1)).toBe(shaft.id);
    expect(order.indexOf(mountedBrick.id)).toBeLessThan(Math.max(order.indexOf(endA.id), order.indexOf(endB.id)));
    expect(result.fallbackPartIds).not.toContain(mountedBrick.id);
  });

  it.each([false, true])("aligns the gear with the bearings before threading the axle, blocked=%s", async blocked => {
    const document = createEmptyDocument();
    const model = connectionFixture([
      partLine("3700", 0, 0, -30), partLine("3700", 0, 0, 30),
      partLine("3705", 0, 10, 0, "0 0 -1 0 1 0 1 0 0"),
      partLine("3647", 0, 10, 0),
    ].join("\n"));
    document.imported = model;
    const [a, b, axle, gear] = model.instances;
    if (blocked) {
      // Block both axial approaches but leave the vertical approach open.
      document.bricks = [-4, 4].map(z => ({ ...brick(`wall-${z}`, "brick-2x2", -1.5), z }));
    }
    const result = await generateAutomaticInstructionSteps(document);
    const order = result.steps.flatMap(step => step.partIds);
    expect(order).toHaveLength(4 + document.bricks.length);
    for (const part of [a, b, gear]) {
      expect(order).toContain(part.id);
      expect(order.indexOf(part.id)).toBeLessThan(order.indexOf(axle.id));
    }
    expect(result.steps.findIndex(step => step.partIds.includes(gear.id))).toBeLessThanOrEqual(
      result.steps.findIndex(step => step.partIds.includes(axle.id)));
    if (blocked) {
      const sharedStep = result.steps.findIndex(step => step.partIds.includes(axle.id));
      expect(result.steps[sharedStep].partIds).toContain(gear.id);
      expect(result.fallbackPartIds).toContain(gear.id);
      expect(result.fallbackPartIds).not.toContain(a.id);
      expect(result.fallbackPartIds).not.toContain(b.id);
      expect(result.constrainedSteps).toEqual([sharedStep + 1]);
    } else expect(result.missingGeometryPartIds).toContain(gear.id);
  });

  it("recognizes a native support under an imported plate", async () => {
    const document = createEmptyDocument();
    document.bricks = [brick("base", "brick-2x4", 0)];
    const fixture = connectionFixture([partLine("3001", 0, -24), partLine("3023b")].join("\n"));
    fixture.resources = {
      ...fixture.resources,
      ...Object.fromEntries([...brickLibrary.files, ...plateLibrary.files].map(file => [file.path, file])),
    };
    const plate = fixture.instances[1];
    const { matrix } = constructionTransform(fixture, plate.id, { x: 0, y: 1.2, z: 0 });
    document.imported = { ...fixture, instances: [{ ...plate, matrix }] };
    const result = await generateAutomaticInstructionSteps(document);
    expect(result.steps.map(step => step.partIds)).toEqual([["base"], [plate.id]]);
    expect(result.unconnectedPartIds).toEqual([]);
    expect(result.fallbackPartIds).toEqual([]);
  });

  it("orders a connected imported support before its upper plate", async () => {
    const model = connectionFixture([partLine("3795", 0, -8), partLine("3023b", 160, -8)].join("\n"));
    const catalogResources = Object.fromEntries(plateLibrary.files.map(file => [file.path, file])) as ImportedModel["resources"];
    model.resources = {
      ...model.resources,
      ...catalogResources,
      "parts/3795.dat": { ...catalogResources["parts/3020.dat"], path: "parts/3795.dat", content: supportGeometry },
    };
    const baseId = model.instances[0].id;
    const plateId = model.instances[1].id;
    const snapped = constructionTransform(model, plateId, { x: 0.03, y: 0.4, z: 0.52 });
    const document = createEmptyDocument();
    document.imported = {
      ...model,
      instances: model.instances.map(instance => instance.id === plateId
        ? { ...instance, matrix: snapped.matrix }
        : instance),
    };

    const result = await generateAutomaticInstructionSteps(document);
    expect(result.steps.flatMap(step => step.partIds)).toEqual([baseId, plateId]);
    expect(result.steps.map(step => step.partIds)).toEqual([[baseId], [plateId]]);
    expect(result.unconnectedPartIds).toEqual([]);
  });

  it("orders an imported standard brick base before its snapped upper brick", async () => {
    const model = connectionFixture([partLine("3001", 0, -24), partLine("3004", 160, -8)].join("\n"));
    model.resources = {
      ...model.resources,
      ...Object.fromEntries([...brickLibrary.files, ...plateLibrary.files].map(file => [file.path, file])),
    };
    const [base, upper] = model.instances;
    const stud = describeConnections("3001.dat", model).connectors.find(connector => connector.gender === "M" && connector.clearId === "studC")!;
    const socket = describeConnections("3004.dat", model).connectors.find(connector =>
      connector.gender === "F" && connector.sections.some(section => section.radius === 6),
    )!;
    const snapped = constructionTransform(model, upper.id, {
      x: (stud.frame[3] - socket.frame[3]) / 20 + 0.01,
      y: (24 + socket.frame[7]) / 20,
      z: (stud.frame[11] - socket.frame[11]) / 20 + 0.01,
    });
    expect(snapped.contacts.length).toBeGreaterThan(0);
    const document = createEmptyDocument();
    document.imported = {
      ...model,
      instances: model.instances.map(instance => instance.id === upper.id
        ? { ...instance, matrix: snapped.matrix }
        : instance),
    };
    const result = await generateAutomaticInstructionSteps(document);
    expect(result.steps.map(step => step.partIds)).toEqual([[base.id], [upper.id]]);
  });

  it("keeps geometry-unverified parts in generated steps and marks the fallback", async () => {
    const source = `${partLine("3001")}\n${partLine("3004", 240)}\n`;
    const document = createEmptyDocument();
    document.imported = {
      version: 1, format: "ldr", sourceName: "unconnected.ldr", originalBytes: [],
      sourceText: source, ...parseLDraw(source), resources: {}, legalDocuments: [],
    };
    document.imported.instances[0].part.status = "resolved";
    document.imported.instances[1].part.status = "missing";
    const result = await generateAutomaticInstructionSteps(document);
    expect(result.steps.flatMap(step => step.partIds)).toHaveLength(2);
    expect(new Set(result.steps.flatMap(step => step.partIds)).size).toBe(2);
    expect(result.unconnectedPartIds).toHaveLength(2);
    expect(result.missingGeometryPartIds).toEqual(document.imported.instances.map(instance => instance.id));
    expect(result.fallbackPartIds).toHaveLength(2);
  });

  it("still includes a part when every insertion path is blocked", async () => {
    const document = createEmptyDocument();
    document.bricks = [
      brick("installed", "brick-2x2", 0),
      brick("blocked", "brick-2x2", 0),
    ];
    const result = await generateAutomaticInstructionSteps(document);
    const order = result.steps.flatMap(step => step.partIds);
    expect(order.toSorted()).toEqual(["blocked", "installed"]);
    expect(order.indexOf("installed")).toBeLessThan(order.indexOf("blocked"));
    const parts = new Map(document.bricks.map(part => [part.id, part]));
    expect(await hasClearInsertionPath("blocked", new Set(["installed"]), undefined, new Map(),
      parts, nativeBrickLinks(undefined, document.bricks))).toBe(false);
    expect(result.fallbackPartIds).toContain("blocked");
    expect(result.insertionWarningPartIds).toContain("blocked");
  });

  it("keeps generated steps within their part-count limit", async () => {
    const document = createEmptyDocument();
    document.bricks = Array.from({ length: 12 }, (_, index) => brick(`stack-${index}`, "brick-1x2", index * 1.2));
    const result = await generateAutomaticInstructionSteps(document);
    expect(result.steps.flatMap(step => step.partIds)).toHaveLength(document.bricks.length);
    expect(result.steps.every(step => step.partIds.length <= 4)).toBe(true);
  });

  it("honors cancellation before analyzing the model", async () => {
    const document = createEmptyDocument();
    document.bricks = [brick("base", "brick-2x4", 0)];
    const controller = new AbortController();
    controller.abort();
    await expect(generateAutomaticInstructionSteps(document, controller.signal)).rejects.toHaveProperty("name", "AbortError");
  });

  it("reports connection analysis and completed instruction parts separately", async () => {
    const document = createEmptyDocument();
    document.bricks = Array.from({ length: 8 }, (_, index) =>
      brick(`progress-${index}`, "brick-1x2", index * 1.2));
    const progress: { phase: string; completed: number; total: number }[] = [];
    const result = await generateAutomaticInstructionSteps(document, undefined, update => {
      progress.push({ phase: update.phase, completed: update.completed, total: update.total });
    });
    expect(progress.some(update => update.phase === "connections" && update.completed === update.total)).toBe(true);
    const steps = progress.filter(update => update.phase === "steps").map(update => update.completed);
    expect(steps.at(-1)).toBe(document.bricks.length);
    expect(steps.every((completed, index) => index === 0 || completed >= steps[index - 1])).toBe(true);
    expect(result.steps.flatMap(step => step.partIds)).toHaveLength(document.bricks.length);
  });

  it("honors cancellation while checking an insertion route", async () => {
    const document = createEmptyDocument();
    document.bricks = Array.from({ length: 8 }, (_, index) =>
      brick(`cancel-route-${index}`, "brick-1x2", index * 1.2));
    const controller = new AbortController();
    let cancelledDuringPath = false;
    const generation = generateAutomaticInstructionSteps(document, controller.signal, update => {
      if (update.phase === "steps" && update.path && update.path.completed >= 16) {
        cancelledDuringPath = true;
        controller.abort();
      }
    });
    await expect(generation).rejects.toHaveProperty("name", "AbortError");
    expect(cancelledDuringPath).toBe(true);
  });

  it("exports generated IO steps while keeping the original Studio instruction file as a backup", async () => {
    const source = `${partLine("3001")}\n0 STEP\n`;
    const xml = "<Instruction><Pages><Page><Slot><Step SerializedIndex='0'/></Slot></Page></Pages></Instruction>";
    const originalBytes = writeZip({
      "model.ldr": new TextEncoder().encode(source),
      "model.ins": new TextEncoder().encode(xml),
    });
    const document = createEmptyDocument();
    document.imported = {
      version: 1, format: "io", sourceName: "build.io", originalBytes: [...originalBytes],
      sourceText: source, ...parseLDraw(source),
      resources: Object.fromEntries([...brickLibrary.files, ...plateLibrary.files].map(file => [file.path, file])),
      legalDocuments: [],
    };
    document.imported.instances.forEach(instance => { instance.part.status = "resolved"; });
    document.instructions = readStudioInstructions(xml, sourceInstructionPlan(document.imported));
    const generated = await generateAutomaticInstructionSteps(document);
    document.instructions = {
      ...document.instructions,
      source: "manual",
      edited: true,
      steps: generated.steps,
      warnings: [],
      studioLayout: undefined,
    };

    const entries = readZip(exportIO(document), { names: ["model.ldr", "model.ins", "BrickBuilder/original/model.ins"] });
    expect(new TextDecoder().decode(entries["BrickBuilder/original/model.ins"])).toBe(xml);
    expect(new TextDecoder().decode(entries["model.ldr"]).match(/^\s*0 STEP\s*$/gm)).toHaveLength(generated.steps.length + 1);
    expect(new TextDecoder().decode(entries["model.ins"])).not.toBe(xml);
  });
});
