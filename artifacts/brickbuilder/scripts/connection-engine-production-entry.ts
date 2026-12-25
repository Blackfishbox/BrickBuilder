import { activeConnections, snapConnection } from "../src/features/connections/engine";
import { describeConnections } from "../src/features/connections/description";
import { hierarchyRecords, shadowRecords } from "../src/features/connections/dataset";
import { parseLDraw } from "../src/features/formats/ldraw/parser";
import type { ImportedModel } from "../src/features/formats/types";
import type { BuilderDocument } from "../src/features/editor/model";
import { loadProject, saveProject } from "../src/storage/database";
import { ensureBundledPackages } from "../src/features/parts/library";
import { resolveGeometry } from "../src/features/formats/geometry-resolver";

const sourceText = [
  "0 Offline connector snap smoke test",
  "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 160 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
].join("\n");
const model: ImportedModel = {
  version: 1,
  format: "ldr",
  sourceName: "offline-connection-smoke.ldr",
  sourceText,
  originalBytes: [...new TextEncoder().encode(sourceText)],
  ...parseLDraw(sourceText),
  resources: {},
  legalDocuments: [],
};
model.instances.forEach(instance => { instance.part.status = "resolved"; });

const smokeWindow = window as typeof window & {
  __connectionOfflineSmoke?: {
    status: "passed" | "failed";
    connectorCounts: number[];
    hierarchyRecords: number;
    shadowRecords: number;
    contacts: number;
    error?: string;
  };
  __brickBuilderOfflineDragModelId?: string;
  __brickBuilderOfflineDragInstanceIds?: string[];
  __brickBuilderOfflineDragReadModel?: (id: string) => Promise<{
    projectId: string;
    instances: { id: string; reference: string; matrix: number[] }[];
    connections: { id: string; targetId: string }[];
  } | null>;
  __brickBuilderOfflineDragScan?: (ids: string[]) => unknown[] | null;
  __brickBuilderOfflineDragProbe?: {
    pick: (x: number, y: number) => { id: string; point: [number, number, number] } | null;
  };
};

let connectorCounts: number[] = [];
let contacts = 0;
let loadedHierarchyRecords = 0;
let loadedShadowRecords = 0;
try {
  connectorCounts = ["3001.dat", "3003.dat"].map(reference =>
    describeConnections(reference).connectors.length,
  );
  const snapResult = snapConnection(model, model.instances[1].id, { x: 0.49, y: 1.2, z: 0.49 });
  contacts = snapResult?.contacts.length ?? 0;
  loadedHierarchyRecords = Object.keys(hierarchyRecords()).length;
  loadedShadowRecords = Object.keys(shadowRecords()).length;

  if (connectorCounts.some(count => count === 0)) throw new Error("Real connector descriptions were empty.");
  if (!snapResult || snapResult.status !== "candidate" || contacts === 0) {
    throw new Error("The real-data snap did not produce a connector contact.");
  }
  smokeWindow.__connectionOfflineSmoke = {
    status: "passed",
    connectorCounts,
    hierarchyRecords: loadedHierarchyRecords,
    shadowRecords: loadedShadowRecords,
    contacts,
  };
} catch (error) {
  smokeWindow.__connectionOfflineSmoke = {
    status: "failed",
    connectorCounts,
    hierarchyRecords: loadedHierarchyRecords,
    shadowRecords: loadedShadowRecords,
    contacts,
    error: error instanceof Error ? error.message : String(error),
  };
}

const dragStorageKey = "brickbuilder-offline-drag-production-model";
let dragProjectId = localStorage.getItem(dragStorageKey);
if (!dragProjectId) {
  await ensureBundledPackages();
  const dragSourceText = [
    "0 Offline editor drag smoke test",
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 400 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
  ].join("\n");
  const dragModel: ImportedModel = {
    version: 1,
    format: "ldr",
    sourceName: "offline-editor-drag-smoke.ldr",
    sourceText: dragSourceText,
    originalBytes: [...new TextEncoder().encode(dragSourceText)],
    ...parseLDraw(dragSourceText),
    resources: {},
    legalDocuments: [],
  };
  await resolveGeometry(dragModel, { online: false });
  const now = new Date().toISOString();
  const document: BuilderDocument = {
    schemaVersion: 1,
    id: crypto.randomUUID(),
    name: "Offline connection drag smoke",
    createdAt: now,
    updatedAt: now,
    bricks: [],
    metadata: {},
    imported: dragModel,
  };
  await saveProject(document);
  dragProjectId = document.id;
  localStorage.setItem(dragStorageKey, dragProjectId);
}

const storedDragProject = await loadProject(dragProjectId);
if (!storedDragProject?.imported || storedDragProject.imported.instances.length !== 2) {
  throw new Error("The representative offline editor model is missing from local storage.");
}
const dragInstanceIds = storedDragProject.imported.instances.map(instance => instance.id);
smokeWindow.__brickBuilderOfflineDragModelId = dragProjectId;
smokeWindow.__brickBuilderOfflineDragInstanceIds = dragInstanceIds;
smokeWindow.__brickBuilderOfflineDragReadModel = async id => {
  const saved = await loadProject(id);
  if (!saved?.imported) return null;
  return {
    projectId: saved.id,
    instances: saved.imported.instances.map(instance => ({
      id: instance.id,
      reference: instance.reference,
      matrix: [...instance.matrix],
    })),
    connections: saved.imported.instances.flatMap(instance =>
      activeConnections(saved.imported!, instance.id).map(connection => ({
        id: instance.id,
        targetId: connection.targetId,
      })),
    ),
  };
};
let scannedParts: unknown[] | null = null;
smokeWindow.__brickBuilderOfflineDragScan = ids => {
  if (scannedParts) return scannedParts;
  const host = document.querySelector<HTMLElement>('[data-testid="canvas-3d"]');
  const probe = smokeWindow.__brickBuilderOfflineDragProbe;
  if (!host || !probe) return null;
  const rectangle = host.getBoundingClientRect();
  const parts = new Map<string, {
    id: string;
    start: { x: number; y: number };
    highest: { x: number; y: number; worldY: number };
    hits: number;
  }>();
  for (let y = rectangle.top + 4; y < rectangle.bottom - 4; y += 8) {
    for (let x = rectangle.left + 4; x < rectangle.right - 4; x += 8) {
      const hit = probe.pick(x, y);
      if (!hit || !ids.includes(hit.id)) continue;
      let part = parts.get(hit.id);
      if (!part) {
        part = {
          id: hit.id,
          start: { x, y },
          highest: { x, y, worldY: hit.point[1] },
          hits: 0,
        };
        parts.set(hit.id, part);
      }
      part.hits++;
      if (hit.point[1] > part.highest.worldY) {
        part.highest = { x, y, worldY: hit.point[1] };
      }
    }
  }
  if (parts.size === ids.length) scannedParts = [...parts.values()];
  return scannedParts;
};

await import("../src/main");
