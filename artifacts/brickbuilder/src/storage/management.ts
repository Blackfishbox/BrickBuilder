import {
  builderDatabase,
  clearPendingPdfCacheCleanup,
  listPendingPdfCacheCleanups,
  pdfCacheCleanupRetryMetadata,
  projectMetadataKeys,
  type CollisionResultsRecord,
  type PendingPdfCacheCleanup,
} from "./database";
import { completeProject } from "./project-data";
import { partImageStorage } from "./part-images";
import type { ProjectHistoryRecord } from "./project-history";
import type { BuilderDocument } from "../features/editor/model";
import { translate, translatePlural, type Locale } from "../i18n/messages";
import { isGeneratedProjectName } from "../i18n/project-name";
import {
  clearPdfResumeCache, estimatePdfResumeCacheBytes, hasPdfResumeCache, withPdfResumeLease,
} from "../platform/pdf-resume-cache";

export interface StorageEntry {
  id: string;
  name: string;
  bytes: number;
  detail: string;
}

export interface ProjectStorageEntry extends StorageEntry {
  /** null means the cache could not be checked; allow the user to try clearing it. */
  pdfResumeCache: boolean | null;
}

export interface StorageOverview {
  projects: ProjectStorageEntry[];
  packages: StorageEntry[];
  snapshots: StorageEntry[];
  catalogSnapshots: StorageEntry[];
  partImages: { count: number; bytes: number };
  pdfResumeData: { bytes?: number; error?: string };
  pendingPdfCacheCleanups: PendingPdfCacheCleanup[];
  browser: { usage?: number; quota?: number; error?: string };
}

export class ProjectDeletedCacheCleanupError extends Error {
  constructor(readonly projectId: string, readonly cleanupError: unknown) {
    super("The project was deleted, but its PDF progress could not be cleared.");
    this.name = "ProjectDeletedCacheCleanupError";
  }
}

const encoder = new TextEncoder();

/** UTF-8 size of the JSON text, without building that text: projects can be large. */
function jsonBytes(value: unknown, seen?: Set<object>): number {
  if (typeof value !== "object" || value === null) {
    const text = JSON.stringify(value) ?? "";
    return typeof value === "string" ? encoder.encode(text).byteLength : text.length;
  }
  // Files are stored as they are, not as text.
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value.byteLength;
  if (seen?.has(value)) return 1;
  seen?.add(value);
  let bytes = 2, entries = 0;
  if (Array.isArray(value)) {
    for (const entry of value) { bytes += jsonBytes(entry, seen) || 4; entries++; }
  } else for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    bytes += jsonBytes(key) + 1 + jsonBytes(entry, seen); entries++;
  }
  return bytes + Math.max(0, entries - 1);
}

/** Logical payload size, not the browser's IndexedDB allocation size. */
export function estimateRecordBytes(value: unknown): number {
  return jsonBytes(value);
}

const historyBytes = (record: ProjectHistoryRecord) => jsonBytes(record, new Set());
const collisionBytes = ({ boxes, ...record }: CollisionResultsRecord) => boxes.byteLength + estimateRecordBytes(record);

/** The size the storage overview shows for this project, including its undo steps. */
export async function projectStorageBytes(document: BuilderDocument): Promise<number> {
  const [history, collisions] = await Promise.all([
    builderDatabase.projectHistory.get(document.id), builderDatabase.collisionResults.get(document.id),
  ]);
  return estimateRecordBytes(document) + (history ? historyBytes(history) : 0) + (collisions ? collisionBytes(collisions) : 0);
}

async function browserEstimate(locale: Locale): Promise<StorageOverview["browser"]> {
  try {
    if (typeof navigator === "undefined" || !navigator.storage?.estimate) {
      return { error: translate(locale, "storage.browserEstimateUnavailable") };
    }
    const estimate = await navigator.storage.estimate();
    const valid = (value?: number) =>
      value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
    const usage = valid(estimate.usage);
    const quota = valid(estimate.quota);
    return {
      usage, quota,
      ...(usage === undefined || quota === undefined
        ? { error: translate(locale, "storage.browserEstimatePartial") } : {}),
    };
  } catch {
    return { error: translate(locale, "storage.browserEstimateFailed") };
  }
}

async function pdfResumeDataEstimate(locale: Locale): Promise<StorageOverview["pdfResumeData"]> {
  try {
    const bytes = await estimatePdfResumeCacheBytes();
    // Only the Android app keeps progress files; elsewhere there is nothing to report.
    return bytes === null ? {} : { bytes };
  } catch {
    return { error: translate(locale, "storage.pdfResumeSizeUnavailable") };
  }
}

export async function getStorageOverview(locale: Locale = "en"): Promise<StorageOverview> {
  const [browser, pdfResumeData, partImages] = await Promise.all([
    browserEstimate(locale), pdfResumeDataEstimate(locale), partImageStorage(),
  ]);
  const { derivedBytes, projectRecords, packageEntries, snapshots, catalogSnapshots, pendingPdfCacheCleanups } =
    await builderDatabase.transaction("r", [
      builderDatabase.projects, builderDatabase.partPackages, builderDatabase.libraryParts,
      builderDatabase.libraryFiles, builderDatabase.geometrySnapshots, builderDatabase.catalogSnapshots,
      builderDatabase.metadata, builderDatabase.projectHistory, builderDatabase.collisionResults,
      builderDatabase.projectData,
    ], async () => {
      const projectRecords: { id: string; name: string; bytes: number; parts: number; imported: boolean }[] = [];
      // One after another: complete projects can be large.
      for (const id of await builderDatabase.projects.orderBy("updatedAt").reverse().primaryKeys()) {
        const project = await completeProject(builderDatabase.projectData, await builderDatabase.projects.get(id));
        if (project) projectRecords.push({
          id, name: project.name, bytes: estimateRecordBytes(project),
          parts: project.bricks.length + (project.imported?.instances.length ?? 0), imported: !!project.imported,
        });
      }
      const packages = await builderDatabase.partPackages.toArray();
      const snapshots = await builderDatabase.geometrySnapshots.orderBy("createdAt").reverse().toArray();
      const catalogSnapshots = await builderDatabase.catalogSnapshots.toArray();
      const pendingPdfCacheCleanups = await listPendingPdfCacheCleanups();
      const packageEntries = await Promise.all(packages.map(async pkg => {
        const parts = await builderDatabase.libraryParts.where("packageId").equals(pkg.id).toArray();
        const files = await builderDatabase.libraryFiles.where("packageId").equals(pkg.id).toArray();
        return {
          id: pkg.id, name: pkg.title,
          bytes: estimateRecordBytes(pkg) + parts.reduce((sum, p) => sum + estimateRecordBytes(p), 0)
            + files.reduce((sum, f) => sum + estimateRecordBytes(f), 0),
          detail: `${translatePlural(locale, "storage.detail.parts", parts.length)} · ` +
            `${translatePlural(locale, "storage.detail.files", files.length)} · ` +
            translate(locale, "storage.detail.version", { version: pkg.version }),
        };
      }));
      const derivedBytes = new Map<string, number>();
      await builderDatabase.projectHistory.each(record => {
        derivedBytes.set(record.projectId, historyBytes(record));
      });
      await builderDatabase.collisionResults.each(record => {
        derivedBytes.set(record.projectId, (derivedBytes.get(record.projectId) ?? 0) + collisionBytes(record));
      });
      return { derivedBytes, projectRecords, packageEntries, snapshots, catalogSnapshots, pendingPdfCacheCleanups };
    });
  // Cache Storage is independent of IndexedDB and may take an arbitrary amount
  // of time. Do not await it while a Dexie transaction is active: IndexedDB can
  // commit that transaction before the external promise resolves.
  const projectEntries = await Promise.all(projectRecords.map(async project => {
    let pdfResumeCache: boolean | null;
    try { pdfResumeCache = await hasPdfResumeCache(project.id); }
    catch { pdfResumeCache = null; }
    return {
      id: project.id, name: project.name || translate(locale, "project.new"),
      bytes: project.bytes + (derivedBytes.get(project.id) ?? 0),
      detail: `${translatePlural(locale, "storage.detail.parts", project.parts)}` +
        (project.imported ? translate(locale, "storage.detail.projectImported") : ""),
      pdfResumeCache,
    };
  }));
  return {
    browser,
    partImages,
    pdfResumeData,
    pendingPdfCacheCleanups,
    projects: projectEntries,
    packages: packageEntries,
    snapshots: snapshots.map(snapshot => ({
      id: snapshot.id, name: snapshot.roots.join(", ") || translate(locale, "storage.detail.importGeometry"),
      bytes: estimateRecordBytes(snapshot),
      detail: `${translatePlural(locale, "storage.detail.files", snapshot.files.length)} · ` +
        new Date(snapshot.createdAt).toLocaleString(locale),
    })),
    catalogSnapshots: catalogSnapshots.map((snapshot, index) => ({
      id: snapshot.id,
      name: translate(locale, "storage.catalogCache"),
      bytes: snapshot.bytes.byteLength,
      detail: translate(locale, "storage.catalogCacheDetail", { index: index + 1 }),
    })),
  };
}

/** Only the reusable copy is removed; project-owned resources are independent. */
export async function removeGeometrySnapshot(id: string): Promise<void> {
  await builderDatabase.geometrySnapshots.delete(id);
}

/** Explicit user action only. Package files are never quota-evicted. */
export async function removeInstalledPackage(id: string): Promise<void> {
  await builderDatabase.transaction("rw", [
    builderDatabase.partPackages, builderDatabase.libraryParts, builderDatabase.libraryFiles,
  ], async () => {
    await builderDatabase.libraryParts.where("packageId").equals(id).delete();
    await builderDatabase.libraryFiles.where("packageId").equals(id).delete();
    await builderDatabase.partPackages.delete(id);
  });
}

export async function removeStoredProject(id: string, currentProjectId: string): Promise<void> {
  await builderDatabase.transaction("rw", [
    builderDatabase.projects, builderDatabase.metadata, builderDatabase.projectHistory,
    builderDatabase.collisionResults, builderDatabase.projectData,
  ], async () => {
    const active = await builderDatabase.metadata.get("activeProjectId");
    // Protect both the mounted editor and the persisted pointer (including another tab).
    if (id === currentProjectId || id === active?.value) {
      throw new Error("Dieses Projekt ist geöffnet. Öffne zuerst ein anderes Projekt, bevor du es löschst.");
    }
    const project = await builderDatabase.projects.get(id);
    await builderDatabase.metadata.put(pdfCacheCleanupRetryMetadata(id, project?.name ?? ""));
    await builderDatabase.projects.delete(id);
    await builderDatabase.projectData.where("projectId").equals(id).delete();
    await builderDatabase.projectHistory.delete(id);
    await builderDatabase.collisionResults.delete(id);
    await builderDatabase.metadata.bulkDelete(projectMetadataKeys(id));
  });
  try {
    await retryProjectPdfCacheCleanup(id);
  } catch (error) {
    throw new ProjectDeletedCacheCleanupError(id, error);
  }
}

function isUntouchedProject(project: BuilderDocument): boolean {
  return isGeneratedProjectName(project.name) && !project.bricks.length && !project.imported
    && !project.inventory && !project.instructions && !project.groups?.length && !project.joints?.length
    && !Object.keys(project.metadata ?? {}).length;
}

/**
 * Leaves no empty "New model" behind when another project opens. Only a project that was
 * never named, built on or given a parts list goes; what counts is the stored state.
 */
export async function removeUntouchedProject(id: string, currentProjectId: string): Promise<boolean> {
  const project = await builderDatabase.projects.get(id);
  if (!project || !isUntouchedProject(project) || "importedData" in project && project.importedData) return false;
  const history = await builderDatabase.projectHistory.get(id);
  if (history && (history.past.length || history.future.length)) return false;
  await removeStoredProject(id, currentProjectId);
  return true;
}

/** Retry cleanup after the project record has already been deleted. */
export async function retryProjectPdfCacheCleanup(id: string): Promise<void> {
  await clearPdfResumeCache(id);
  await clearPendingPdfCacheCleanup(id);
}

/** Clear only this project's resumable PDF files, without deleting project data. */
export async function clearProjectPdfResumeData(id: string, locale: Locale = "en"): Promise<void> {
  await withPdfResumeLease(
    id,
    () => clearPdfResumeCache(id),
    translate(locale, "storage.pdfProgressBusy"),
  );
}

/**
 * Clears user-removable offline data in one transaction, while protecting both
 * the mounted project and the persisted active-project pointer.
 */
export async function clearRemovableStorage(currentProjectId: string): Promise<{
  projects: number;
  packages: number;
  snapshots: number;
  catalogSnapshots: number;
}> {
  const result = await builderDatabase.transaction("rw", [
    builderDatabase.projects, builderDatabase.metadata, builderDatabase.partPackages,
    builderDatabase.libraryParts, builderDatabase.libraryFiles, builderDatabase.geometrySnapshots,
    builderDatabase.catalogSnapshots, builderDatabase.projectHistory, builderDatabase.collisionResults,
    builderDatabase.projectData, builderDatabase.partImages,
  ], async () => {
    const active = await builderDatabase.metadata.get("activeProjectId");
    const protectedIds = new Set([currentProjectId, active?.value].filter((id): id is string => Boolean(id)));
    const projectIds = (await builderDatabase.projects.toCollection().primaryKeys())
      .filter(id => !protectedIds.has(id));
    const removedProjects = await builderDatabase.projects.bulkGet(projectIds);
    const cleanupRecords = projectIds.map((id, index) =>
      pdfCacheCleanupRetryMetadata(id, removedProjects[index]?.name ?? ""));
    const packageIds = await builderDatabase.partPackages.toCollection().primaryKeys();
    const snapshotCount = await builderDatabase.geometrySnapshots.count();
    const catalogSnapshotCount = await builderDatabase.catalogSnapshots.count();

    await builderDatabase.projects.bulkDelete(projectIds);
    await builderDatabase.projectData.where("projectId").anyOf(projectIds).delete();
    await builderDatabase.projectHistory.bulkDelete(projectIds);
    await builderDatabase.collisionResults.bulkDelete(projectIds);
    await builderDatabase.metadata.bulkDelete(projectIds.flatMap(projectMetadataKeys));
    if (cleanupRecords.length > 0) await builderDatabase.metadata.bulkPut(cleanupRecords);
    await builderDatabase.libraryParts.clear();
    await builderDatabase.libraryFiles.clear();
    await builderDatabase.partPackages.clear();
    await builderDatabase.geometrySnapshots.clear();
    await builderDatabase.catalogSnapshots.clear();
    await builderDatabase.partImages.clear();

    return {
      removedProjectIds: projectIds,
      counts: {
        projects: projectIds.length,
        packages: packageIds.length,
        snapshots: snapshotCount,
        catalogSnapshots: catalogSnapshotCount,
      },
    };
  });
  await Promise.allSettled(
    result.removedProjectIds.map(id => retryProjectPdfCacheCleanup(id)),
  );
  return result.counts;
}
