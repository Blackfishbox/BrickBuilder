import Dexie, { type Table } from "dexie";

import { documentPartCount, type BuilderDocument } from "@/features/editor/model";
import type { InstalledPackage, LibraryPart, StoredLibraryFile } from "@/features/parts/types";
import type { RetrievalSnapshot } from "@/features/formats/types";
import { validateInventory } from "@/features/inventory/accounting";
import type { CollisionIndexState } from "@/features/engine/collision-pairs";
import type { Nudge } from "@/features/engine/collision-slack";
import { decodeHistory, encodeHistory, type ProjectHistory, type ProjectHistoryRecord } from "./project-history";

/** Derived data only: a project can always be checked again without it. */
export interface CollisionResultsRecord extends CollisionIndexState {
  projectId: string;
  /** Identifies the code and data that produced the results. */
  build: string;
  /** Movements within the building slack that freed parts of this project. */
  movements: Nudge[];
}

interface AppMetadata {
  key: string;
  value: string;
}

export const PDF_CACHE_CLEANUP_RETRY_PREFIX = "pdf-cache-cleanup-retry:";

export interface PendingPdfCacheCleanup {
  projectId: string;
  projectName: string;
}

export function pdfCacheCleanupRetryMetadata(projectId: string, projectName: string): AppMetadata {
  return { key: `${PDF_CACHE_CLEANUP_RETRY_PREFIX}${projectId}`, value: projectName };
}

export async function listPendingPdfCacheCleanups(): Promise<PendingPdfCacheCleanup[]> {
  const records = await builderDatabase.metadata
    .where("key")
    .startsWith(PDF_CACHE_CLEANUP_RETRY_PREFIX)
    .toArray();
  return records.map(({ key, value }) => ({
    projectId: key.slice(PDF_CACHE_CLEANUP_RETRY_PREFIX.length),
    projectName: value,
  })).filter(({ projectId }) => projectId.length > 0);
}

export async function clearPendingPdfCacheCleanup(projectId: string): Promise<void> {
  await builderDatabase.metadata.delete(`${PDF_CACHE_CLEANUP_RETRY_PREFIX}${projectId}`);
}

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: string;
  brickCount: number;
}
const SUMMARY_PREFIX = "project-summary:";
function summaryMetadata(document: BuilderDocument): AppMetadata {
  const summary: ProjectSummary = {
    id: document.id, name: document.name, updatedAt: document.updatedAt,
    brickCount: documentPartCount(document),
  };
  return { key: SUMMARY_PREFIX + document.id, value: JSON.stringify(summary) };
}

class BuilderDatabase extends Dexie {
  projects!: Table<BuilderDocument, string>;
  metadata!: Table<AppMetadata, string>;
  partPackages!: Table<InstalledPackage, string>;
  libraryParts!: Table<LibraryPart, string>;
  libraryFiles!: Table<StoredLibraryFile, string>;
  geometrySnapshots!: Table<RetrievalSnapshot, string>;
  catalogSnapshots!: Table<{ id: string; bytes: Uint8Array }, string>;
  projectHistory!: Table<ProjectHistoryRecord, string>;
  collisionResults!: Table<CollisionResultsRecord, string>;

  constructor() {
    super("brickbuilder-mobile");
    this.version(1).stores({
      projects: "id, name, updatedAt",
      metadata: "key",
    });
    this.version(2).stores({
      projects: "id, name, updatedAt",
      metadata: "key",
      partPackages: "id",
      libraryParts: "id, packageId, ldrawId, category",
      libraryFiles: "id, packageId",
    });
    this.version(3).stores({ geometrySnapshots: "id, createdAt" });
    this.version(4).stores({ catalogSnapshots: "id" });
    this.version(5).stores({ projectHistory: "projectId" });
    this.version(6).stores({ collisionResults: "projectId" });
  }
}

export const builderDatabase = new BuilderDatabase();

export async function saveProject(document: BuilderDocument, history?: ProjectHistory): Promise<void> {
  validateInventory(document);
  const savedDocument = { ...document, updatedAt: new Date().toISOString() };
  await builderDatabase.transaction("rw", builderDatabase.projects, builderDatabase.metadata, async () => {
    await builderDatabase.projects.put(savedDocument);
    await builderDatabase.metadata.put(summaryMetadata(savedDocument));
    await builderDatabase.metadata.put({
      key: "activeProjectId",
      value: savedDocument.id,
    });
  });
  if (history) await saveProjectHistory(document, savedDocument.updatedAt, history);
}

/**
 * Undo/redo is a convenience on top of the project: it is written separately so
 * that running out of space for it never prevents saving the model itself.
 */
export async function saveProjectHistory(
  document: BuilderDocument, stamp: string, history: ProjectHistory,
): Promise<void> {
  try {
    await builderDatabase.transaction("rw", builderDatabase.projects, builderDatabase.projectHistory, async () => {
      // Never attach a history to a different saved state (e.g. from another tab).
      if ((await builderDatabase.projects.get(document.id))?.updatedAt !== stamp) return;
      await builderDatabase.projectHistory.put(encodeHistory(document, history, stamp));
    });
  } catch (error) {
    console.warn("Undo history could not be saved.", error);
    await builderDatabase.projectHistory.delete(document.id).catch(() => undefined);
  }
}

/** `project` must be the unmodified record as read from the database. */
export async function loadProjectHistory(project: BuilderDocument): Promise<ProjectHistory> {
  try {
    return decodeHistory(project, await builderDatabase.projectHistory.get(project.id));
  } catch (error) {
    console.warn("Undo history could not be loaded.", error);
    return { past: [], future: [] };
  }
}

export async function refreshProjectSummary(document: BuilderDocument): Promise<void> {
  await builderDatabase.transaction("rw", builderDatabase.metadata, async () => {
    await builderDatabase.metadata.put(summaryMetadata(document));
  });
}

/** Single transaction protects both the previous model and active project pointer. */
export async function createImportedProject(previous: BuilderDocument, imported: BuilderDocument): Promise<void> {
  validateInventory(previous); validateInventory(imported);
  if (previous.id === imported.id) throw new Error("Import muss ein neues Projekt anlegen.");
  await builderDatabase.transaction("rw", builderDatabase.projects, builderDatabase.metadata, async () => {
    if (await builderDatabase.projects.get(imported.id)) throw new Error("Projekt-ID bereits vorhanden.");
    const persistedPrevious = await builderDatabase.projects.get(previous.id);
    const previousToKeep = persistedPrevious && persistedPrevious.updatedAt.localeCompare(previous.updatedAt) > 0
      ? persistedPrevious
      : previous;
    await builderDatabase.projects.put(previousToKeep);
    await builderDatabase.projects.add(imported);
    await builderDatabase.metadata.bulkPut([summaryMetadata(previousToKeep), summaryMetadata(imported)]);
    await builderDatabase.metadata.put({ key: "activeProjectId", value: imported.id });
  });
}

export async function loadCurrentProject(): Promise<BuilderDocument | null> {
  const active = await builderDatabase.metadata.get("activeProjectId");
  if (active) {
    const project = await builderDatabase.projects.get(active.value);
    if (project) return project;
  }
  return (await builderDatabase.projects.orderBy("updatedAt").last()) ?? null;
}

export async function loadProject(id: string): Promise<BuilderDocument | null> {
  return (await builderDatabase.projects.get(id)) ?? null;
}

export async function listProjects(): Promise<BuilderDocument[]> {
  return builderDatabase.projects.orderBy("updatedAt").reverse().toArray();
}

/** Lists never retain a second full copy of every imported model and archive. */
export async function listProjectSummaries(): Promise<ProjectSummary[]> {
  const ids = await builderDatabase.projects.toCollection().primaryKeys();
  const cached = await builderDatabase.metadata.bulkGet(ids.map(id => SUMMARY_PREFIX + id));
  const result: ProjectSummary[] = [];
  for (let index = 0; index < ids.length; index++) {
    let summary: ProjectSummary | undefined;
    if (cached[index]) {
      try {
        const parsed = JSON.parse(cached[index]!.value) as ProjectSummary;
        if (parsed.id === ids[index] && typeof parsed.name === "string" &&
            typeof parsed.updatedAt === "string" && Number.isFinite(parsed.brickCount)) summary = parsed;
      } catch { /* Rebuild missing or malformed derived metadata from its project. */ }
    }
    if (!summary) {
      // Legacy projects are visited one at a time, never loaded into one array.
      summary = await builderDatabase.transaction("rw", builderDatabase.projects, builderDatabase.metadata, async () => {
        const document = await builderDatabase.projects.get(ids[index]);
        if (!document) return undefined;
        const metadata = summaryMetadata(document);
        await builderDatabase.metadata.put(metadata);
        return JSON.parse(metadata.value) as ProjectSummary;
      });
    }
    if (summary) result.push(summary);
  }
  return result.sort((first, second) => second.updatedAt.localeCompare(first.updatedAt));
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (!navigator.storage?.persist) return false;
  return navigator.storage.persist();
}
