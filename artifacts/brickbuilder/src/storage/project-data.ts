import type { Table } from "dexie";
import type { BuilderDocument } from "@/features/editor/model";
import type { ImportedModel, ModelGeometryFile } from "@/features/formats/types";

/**
 * An imported model consists mostly of data that building never changes: the
 * uploaded file, its text and the part geometries. It is kept in separate,
 * immutable records, so saving an edit writes only the edited document.
 */
export const STABLE_KEYS = ["originalBytes", "sourceText", "sections", "legalDocuments", "retrievalSnapshots"] as const;
type StableKey = (typeof STABLE_KEYS)[number];

/** Never changed after it was written; a new version gets a new `id`. */
export interface ProjectDataRecord {
  id: string;
  projectId: string;
  fields: Partial<Pick<ImportedModel, StableKey>>;
  resources: ImportedModel["resources"];
}

interface ImportedDataReference {
  /** `id`s of the data records; the numbers below are positions in this list. */
  records: string[];
  fields: Partial<Record<StableKey, number>>;
  /** Every geometry file in its original order. */
  resources: [path: string, record: number][];
}

/** Projects saved by older versions have no `importedData` and are complete. */
export type ProjectRecord = BuilderDocument & { importedData?: ImportedDataReference };

/** Editing adds a small record for each new part; too many are merged again. */
const MAX_RECORDS = 40;

/** What is already stored for a model that is open in this tab. */
interface Stored {
  projectId: string;
  fields: Map<StableKey, { value: unknown; record: string }>;
  files: WeakMap<ModelGeometryFile, string>;
}
/** The uploaded bytes stay the same object through all edits of a project. */
const stored = new WeakMap<object, Stored>();

function remember(model: ImportedModel, projectId: string, reference: ImportedDataReference) {
  if (typeof model.originalBytes !== "object" || !model.originalBytes) return;
  const entry: Stored = { projectId, fields: new Map(), files: new WeakMap() };
  for (const key of STABLE_KEYS) {
    const record = reference.fields[key];
    if (record !== undefined) entry.fields.set(key, { value: model[key], record: reference.records[record] });
  }
  for (const [path, record] of reference.resources) {
    entry.files.set(model.resources[path], reference.records[record]);
  }
  stored.set(model.originalBytes, entry);
}

/**
 * Writes the project within the running transaction. Call the returned function
 * once the transaction has been committed; the next save then skips unchanged data.
 */
export async function putProject(
  projects: Table<ProjectRecord, string>, data: Table<ProjectDataRecord, string>, document: BuilderDocument,
): Promise<() => void> {
  const present = new Set(await data.where("projectId").equals(document.id).primaryKeys());
  const model = document.imported;
  if (!model) {
    await projects.put(document);
    if (present.size) await data.bulkDelete([...present]);
    return () => undefined;
  }
  const split = (known: Stored | undefined) => {
    const added: ProjectDataRecord = { id: crypto.randomUUID(), projectId: document.id, fields: {}, resources: {} };
    const reference: ImportedDataReference = { records: [], fields: {}, resources: [] };
    const positions = new Map<string, number>();
    const position = (record: string) => {
      let index = positions.get(record);
      if (index === undefined) { index = reference.records.push(record) - 1; positions.set(record, index); }
      return index;
    };
    // Another tab may have replaced or deleted the records since the last save.
    const usable = (record: string | undefined) => record !== undefined && present.has(record) ? record : undefined;
    for (const key of STABLE_KEYS) {
      if (model[key] === undefined) continue;
      const previous = known?.fields.get(key);
      const record = previous && previous.value === model[key] ? usable(previous.record) : undefined;
      if (!record) Object.assign(added.fields, { [key]: model[key] });
      reference.fields[key] = position(record ?? added.id);
    }
    for (const [path, file] of Object.entries(model.resources)) {
      const record = usable(known?.files.get(file));
      if (!record) added.resources[path] = file;
      reference.resources.push([path, position(record ?? added.id)]);
    }
    return { added, reference };
  };
  const known = typeof model.originalBytes === "object" && model.originalBytes ? stored.get(model.originalBytes) : undefined;
  let { added, reference } = split(known?.projectId === document.id ? known : undefined);
  if (reference.records.length > MAX_RECORDS) ({ added, reference } = split(undefined));

  const imported: Partial<ImportedModel> = { ...model, resources: {} };
  for (const key of STABLE_KEYS) delete imported[key];
  if (reference.records.includes(added.id)) await data.add(added);
  await projects.put({ ...document, imported: imported as ImportedModel, importedData: reference });
  const unused = [...present].filter(id => !reference.records.includes(id));
  if (unused.length) await data.bulkDelete(unused);
  return () => remember(model, document.id, reference);
}

/** Completes a project read from the database; both belong into one transaction. */
export async function completeProject(
  data: Table<ProjectDataRecord, string>, project: ProjectRecord | undefined,
): Promise<BuilderDocument | undefined> {
  if (!project?.importedData) return project;
  const { importedData: reference, ...document } = project;
  const records = await data.bulkGet(reference.records);
  const source = (index: number) => {
    const record = records[index];
    if (!record) throw new Error("Gespeicherte Projektdaten sind unvollständig.");
    return record;
  };
  const imported = { ...document.imported! };
  for (const key of STABLE_KEYS) {
    const index = reference.fields[key];
    if (index !== undefined) Object.assign(imported, { [key]: source(index).fields[key] });
  }
  imported.resources = {};
  for (const [path, index] of reference.resources) {
    const file = source(index).resources[path];
    if (!file) throw new Error("Gespeicherte Projektdaten sind unvollständig.");
    imported.resources[path] = file;
  }
  remember(imported, document.id, reference);
  return { ...document, imported };
}
