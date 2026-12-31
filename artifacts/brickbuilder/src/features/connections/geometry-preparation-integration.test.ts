import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Matrix4, Vector3 } from "three";
import type { ImportedModel } from "../formats/types";
import { compilePart, getCompiledPart, hasCompiledPart, type Surface } from "../engine/ldraw-geometry";
import { prepareGeometry } from "../engine/prepare-geometry";
import { studioGeometryFrame } from "../engine/studio-geometry-origin";
import { affine, describeConnections } from "./description";
import { activeConnections, magneticConstructionTransform } from "./engine";

// Entirely synthetic source and connector evidence; never load uploaded models.
vi.mock("./dataset", () => ({
  hierarchyRecord: () => undefined,
  shadowRecord: (path: string) => ({
    "parts/70681.dat": { sha256: "a".repeat(64),
      text: "0 !LDCAD SNAP_CYL [gender=M] [secs=R 4 4] [caps=two] [pos=0 -4 -40]" },
    "parts/synthetic-socket.dat": { sha256: "b".repeat(64),
      text: "0 !LDCAD SNAP_CYL [gender=F] [secs=R 4 4] [caps=two]" },
  } as Record<string, { sha256: string; text: string }>)[path],
}));

type Request = {
  references: string[];
  resources: ImportedModel["resources"];
  format: ImportedModel["format"];
  geometryFallbacks?: ImportedModel["geometryFallbacks"];
};
type Reply =
  | { kind: "part"; reference: string; surfaces: Surface[] }
  | { kind: "done" }
  | { kind: "failure"; message: string };
type WorkerScope = {
  onmessage?: (event: MessageEvent<Request>) => void;
  postMessage: (reply: Reply, options?: StructuredSerializeOptions) => void;
};
let handleRequest: NonNullable<WorkerScope["onmessage"]>;

beforeAll(async () => {
  const scope: WorkerScope = { postMessage: () => {} };
  vi.stubGlobal("self", scope);
  try {
    // Use the actual worker entry point, not a reimplementation of its loop.
    await import("../engine/geometry-preparation.worker");
    handleRequest = scope.onmessage!;
  } finally { vi.unstubAllGlobals(); }
});
afterEach(() => vi.unstubAllGlobals());

function fixture(embedded: boolean) {
  const basis = new Matrix4().makeRotationY(0.63).multiply(new Matrix4().makeRotationX(0.4));
  const localZ = embedded ? -40 : -20;
  const archMatrix = basis.clone().setPosition(4.6, -80, 3.4);
  const socketOrigin = new Vector3(0, -4, localZ).applyMatrix4(archMatrix);
  // The four-LDU cylinder extends along local -Y from its connector origin.
  const contact = new Vector3(0, -6, localZ).applyMatrix4(archMatrix)
    .multiply(new Vector3(1 / 20, -1 / 20, 1 / 20));
  const model: ImportedModel = {
    version: 1, format: "io", sourceName: "synthetic-worker.io", sourceText: "unchanged synthetic source",
    originalBytes: [1, 2, 3], root: "main.ldr", sections: {}, issues: [], legalDocuments: [],
    resources: {
      "parts/70681.dat": { path: "parts/70681.dat", author: "Synthetic fixture",
        license: embedded ? "Project-source" : "CC-BY-4.0",
        content: [
          "0 Synthetic worker fixture", "0 Name: 70681.dat", "0 !LDRAW_ORG Part UPDATE 2023-03",
          "3 16 -10 -4 -50 10 24 10 -10 24 10", "2 24 -10 -4 -50 10 24 10",
        ].join("\n") },
      // Source-backed connectors remain useful even without render triangles.
      "parts/synthetic-socket.dat": { path: "parts/synthetic-socket.dat", author: "Synthetic fixture",
        license: "Project-source", content: "0 Synthetic metadata-only socket" },
      "parts/synthetic-brace.dat": { path: "parts/synthetic-brace.dat", author: "Synthetic fixture",
        license: "Project-source", content: "0 Synthetic brace\n3 16 0 0 0 10 0 0 0 10 0" },
    },
    instances: [
      { id: "arch", reference: "70681.dat", matrix: affine(archMatrix), colorCode: "15", sourcePath: [],
        part: { ldrawId: "70681", status: "resolved" } },
      { id: "socket", reference: "synthetic-socket.dat", matrix: affine(basis.clone().setPosition(socketOrigin)),
        colorCode: "4", sourcePath: [], part: { ldrawId: "synthetic-socket", status: "resolved" } },
      { id: "brace", reference: "synthetic-brace.dat", matrix: affine(new Matrix4().setPosition(500, -80, 500)),
        colorCode: "7", sourcePath: [], part: { ldrawId: "synthetic-brace", status: "resolved" } },
    ],
  };
  return { model, contact };
}

describe("connection frames through actual worker preparation and partial fallback", () => {
  it.each([
    { embedded: false, failAfterFirst: false },
    { embedded: false, failAfterFirst: true },
    { embedded: true, failAfterFirst: false },
    { embedded: true, failAfterFirst: true },
  ])("preserves geometry and contacts: embedded=$embedded, interrupted=$failAfterFirst", async ({ embedded, failAfterFirst }) => {
    const { model, contact } = fixture(embedded);
    const original = structuredClone(model);
    const description = structuredClone(describeConnections("70681.dat", model));
    const requests: Request[] = [], replies: Reply[] = [];
    const transferred: Surface[][] = [], detached: boolean[] = [];
    const terminate = vi.fn();
    let firstInstalled: Surface[] | undefined;
    let remainingWasMissing = false;
    class CompilerWorker {
      onmessage?: (event: MessageEvent<Reply>) => void;
      onerror?: (event: ErrorEvent) => void;
      terminate = terminate;
      postMessage(request: Request) {
        // Isolate resources and compiler caches just as a real worker does.
        const workerRequest = structuredClone(request);
        requests.push(workerRequest);
        const scope: WorkerScope = {
          postMessage: (reply, options) => {
            if (failAfterFirst && reply.kind === "part" && reply.reference === "synthetic-socket.dat") {
              firstInstalled = getCompiledPart(model, "70681.dat");
              remainingWasMissing = !hasCompiledPart(model, "synthetic-socket.dat") &&
                !hasCompiledPart(model, "synthetic-brace.dat");
              throw new Error("Synthetic worker transport interrupted after first part");
            }
            const cloned = structuredClone(reply, options);
            if (reply.kind === "part") {
              detached.push(options!.transfer!.every(buffer => (buffer as ArrayBuffer).byteLength === 0));
              transferred.push((cloned as Extract<Reply, { kind: "part" }>).surfaces);
            }
            replies.push(cloned);
            this.onmessage?.({ data: cloned } as MessageEvent<Reply>);
          },
        };
        vi.stubGlobal("self", scope);
        queueMicrotask(() => handleRequest({ data: workerRequest } as MessageEvent<Request>));
      }
    }
    vi.stubGlobal("Worker", CompilerWorker);
    const progress = vi.fn();
    // Do not compile geometry or query contacts before preparation: either
    // would warm the cache and accidentally bypass the path under test.
    expect(hasCompiledPart(model, "70681.dat")).toBe(false);
    await prepareGeometry(model, { onProgress: progress });
    expect(requests).toHaveLength(1);
    expect(Object.keys(requests[0]).sort()).toEqual(["format", "references", "resources"]);
    expect(requests[0].references).toEqual(["70681.dat", "synthetic-socket.dat", "synthetic-brace.dat"]);
    expect(requests[0].format).toBe("io");
    expect(requests[0].resources).not.toBe(model.resources);
    expect(requests[0].resources).toEqual(model.resources);
    expect(replies.map(reply => reply.kind)).toEqual(failAfterFirst ? ["part", "failure"] : ["part", "part", "part", "done"]);
    if (failAfterFirst) {
      expect(replies[1]).toEqual({ kind: "failure", message: "Synthetic worker transport interrupted after first part" });
      expect(remainingWasMissing).toBe(true);
      expect(firstInstalled).toBe(transferred[0]);
    }
    expect(detached).toEqual(failAfterFirst ? [true] : [true, true, true]);
    expect(terminate).toHaveBeenCalledOnce();
    expect(progress).toHaveBeenLastCalledWith(3, 3);
    expect(hasCompiledPart(model, "synthetic-socket.dat")).toBe(true);
    // This reference was never reached by the interrupted worker. Inspect the
    // installed cache directly, so a lazy compiler call cannot hide a missing fallback.
    const brace = getCompiledPart(model, "synthetic-brace.dat");
    expect(brace).toHaveLength(1);
    expect(Array.from(brace![0].positions)).toEqual([0, 0, 0, 10, 0, 0, 0, 10, 0]);
    const surfaces = compilePart(model, "70681.dat", "16");
    expect(surfaces).toBe(transferred[0]);
    const offset = embedded ? undefined : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 20];
    expect(studioGeometryFrame(surfaces)).toEqual(offset);
    expect(Array.from(surfaces[0].positions)).toEqual(embedded
      ? [-10, -4, -50, 10, 24, 10, -10, 24, 10]
      : [-10, -4, -30, 10, 24, 30, -10, 24, 30]);
    expect(Array.from(surfaces[0].edges)).toEqual(embedded
      ? [-10, -4, -50, 10, 24, 10] : [-10, -4, -30, 10, 24, 30]);
    const colored = compilePart(model, "70681.dat", "4");
    expect(colored[0].positions).toBe(surfaces[0].positions);
    expect(colored[0].edges).toBe(surfaces[0].edges);
    expect(studioGeometryFrame(colored)).toEqual(offset);

    const contacts = activeConnections(model, "arch");
    expect(contacts).toHaveLength(1);
    contacts[0].position.forEach((value, axis) => expect(value).toBeCloseTo(contact.getComponent(axis), 8));
    expect(contacts[0].movingConnectorId).toBe(description.connectors[0].id);
    expect(contacts[0].evidence[0]).toEqual(description.connectors[0].evidence);
    for (const instance of model.instances.slice(0, 2)) {
      const desired = { x: instance.matrix[3] / 20 + 0.2, y: -instance.matrix[7] / 20, z: instance.matrix[11] / 20 };
      const magnetic = magneticConstructionTransform(model, instance.id, desired);
      expect(magnetic.latch).toBeDefined();
      magnetic.transform.matrix.forEach((value, index) => expect(value).toBeCloseTo(instance.matrix[index], 8));
      const committed = { ...model, instances: model.instances.map(part =>
        part.id === instance.id ? { ...part, matrix: magnetic.transform.matrix } : part) };
      const after = activeConnections(committed, instance.id);
      expect(after).toHaveLength(1);
      after[0].position.forEach((value, axis) => expect(value).toBeCloseTo(contact.getComponent(axis), 8));
    }
    // Neither fallback, appearance changes nor repeated preparation may shift
    // installed buffers again or rewrite authoritative project data/evidence.
    await prepareGeometry(model);
    expect(requests).toHaveLength(1);
    expect(compilePart(model, "70681.dat", "16")).toBe(surfaces);
    expect(describeConnections("70681.dat", model)).toEqual(description);
    expect(model).toEqual(original);
  });
});
