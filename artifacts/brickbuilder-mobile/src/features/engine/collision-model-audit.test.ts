import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { builderDatabase } from "@/storage/database";
import { importIO } from "../formats/io/import";
import { collisionWarnings } from "./collision-warning";
import { importedWarningQuery } from "./imported-collision";
import { localPartBounds } from "./stacking";
import { worldMatrix } from "./ldraw-geometry";

// Optional private model audit: never logs source text or model names.
// Public regression coverage uses the synthetic and licensed contact fixtures.
const modelPath = process.env.BRICKBUILDER_COLLISION_IO;
it.skipIf(!modelPath)("audits an explicitly supplied local model without publishing it", async () => {
  await builderDatabase.open();
  const base = process.env.BRICKBUILDER_BENCH_URL, nativeFetch = globalThis.fetch;
  if (base) vi.stubGlobal("window", { location: { href: base } });
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://local.invalid/");
    const path = url.pathname.replace(/^\/+/, "");
    if (base && path.startsWith("api/ldraw/file")) return nativeFetch(new URL(url.pathname + url.search, base), init);
    if (!/^parts\/[a-zA-Z0-9_.-]+$/.test(path)) throw new Error("Unexpected local audit resource");
    return new Response(new Uint8Array(await readFile(resolve("public", path))));
  });
  try {
    const model = (await importIO(new Uint8Array(await readFile(modelPath!)), "local-model.io", { online: !!base })).imported!;
    const result = await collisionWarnings([], model, new AbortController().signal);
    const summary = {
      total: model.instances.length,
      resolved: model.instances.filter(i => i.part.status === "resolved").length,
      uncertain: result.uncertainIds.length,
      colliding: result.boxes.size,
    };
    console.info("Local collision audit:", summary);
    if (process.env.BRICKBUILDER_COLLISION_DETAILS === "true") {
      const query = importedWarningQuery(model), pairs = new Map<string, number>();
      for (let i = 0; i < model.instances.length; i++) for (let j = i + 1; j < model.instances.length; j++) {
        const a = model.instances[i], b = model.instances[j];
        if (a.part.status !== "resolved" || b.part.status !== "resolved") continue;
        const ab = localPartBounds(model, a.reference).clone().applyMatrix4(worldMatrix(a.matrix));
        const bb = localPartBounds(model, b.reference).clone().applyMatrix4(worldMatrix(b.matrix));
        if (!ab.intersectsBox(bb)) continue;
        if (query(a.reference, a.matrix, b.reference, b.matrix) !== "unknown") continue;
        const numeric = (reference: string) => /^\d+[a-z]?(?:\.dat)?$/i.test(reference) ? reference : "custom";
        const key = [numeric(a.reference), numeric(b.reference)].sort().join("/");
        pairs.set(key, (pairs.get(key) ?? 0) + 1);
      }
      console.info("Uncertain standard-part pairs:", Object.fromEntries(pairs));
    }
    expect(summary.total).toBeGreaterThan(0);
    const maximum = process.env.BRICKBUILDER_COLLISION_MAX_UNCERTAIN;
    if (maximum !== undefined) expect(summary.uncertain).toBeLessThanOrEqual(Number(maximum));
  } finally {
    vi.unstubAllGlobals();
    await builderDatabase.delete();
  }
}, 120_000);
