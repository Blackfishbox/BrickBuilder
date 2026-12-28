import type { BuilderDocument } from "@/features/editor/model";
import type { ImportedModel } from "@/features/formats/types";

/** Bump when stored snapshots can no longer be read; old histories are then ignored. */
const HISTORY_FORMAT = 1;
const SHARED_KEYS = ["originalBytes", "sourceText", "legalDocuments"] as const;

export interface ProjectHistory {
  past: BuilderDocument[];
  future: BuilderDocument[];
}

interface StoredSnapshot {
  document: BuilderDocument;
  /** Imported data taken from the saved project instead of being stored again. */
  shared?: { keys: (typeof SHARED_KEYS)[number][]; resources: string[] };
}

export interface ProjectHistoryRecord {
  projectId: string;
  format: number;
  /** `updatedAt` of the saved project this history belongs to. */
  stamp: string;
  past: StoredSnapshot[];
  future: StoredSnapshot[];
}

// Unchanged objects shared between snapshots are stored once by IndexedDB's
// structured clone. Data shared with the project record is left out here.
function encode(document: BuilderDocument, present: BuilderDocument): StoredSnapshot {
  if (!document.imported || !present.imported) return { document };
  const imported: Partial<ImportedModel> = { ...document.imported };
  const keys = SHARED_KEYS.filter(key => imported[key] === present.imported![key]);
  for (const key of keys) delete imported[key];
  const resources: string[] = [];
  const own: ImportedModel["resources"] = {};
  for (const [path, file] of Object.entries(document.imported.resources)) {
    if (present.imported.resources[path] === file) resources.push(path);
    else own[path] = file;
  }
  imported.resources = own;
  return { document: { ...document, imported: imported as ImportedModel }, shared: { keys, resources } };
}

export function encodeHistory(
  present: BuilderDocument, history: ProjectHistory, stamp: string,
): ProjectHistoryRecord {
  return {
    projectId: present.id, format: HISTORY_FORMAT, stamp,
    past: history.past.map(document => encode(document, present)),
    future: history.future.map(document => encode(document, present)),
  };
}

/** Returns an empty history unless the record matches the saved project exactly. */
export function decodeHistory(
  present: BuilderDocument, record: ProjectHistoryRecord | undefined,
): ProjectHistory {
  const empty: ProjectHistory = { past: [], future: [] };
  if (!record || record.format !== HISTORY_FORMAT || record.projectId !== present.id ||
      record.stamp !== present.updatedAt) return empty;
  const restoredResources = new Map<string, ImportedModel["resources"]>();
  const decode = ({ document, shared }: StoredSnapshot): BuilderDocument => {
    if (!shared) return document;
    const source = present.imported!;
    const imported = { ...document.imported! };
    for (const key of shared.keys) Object.assign(imported, { [key]: source[key] });
    const own = Object.keys(imported.resources);
    if (!own.length && shared.resources.length === Object.keys(source.resources).length) {
      imported.resources = source.resources;
    } else {
      const signature = JSON.stringify([shared.resources, own.map(path => [path, imported.resources[path].sha256])]);
      let resources = restoredResources.get(signature);
      if (!resources) {
        resources = { ...imported.resources };
        for (const path of shared.resources) resources[path] = source.resources[path];
        restoredResources.set(signature, resources);
      }
      imported.resources = resources;
    }
    return { ...document, imported };
  };
  return { past: record.past.map(decode), future: record.future.map(decode) };
}
