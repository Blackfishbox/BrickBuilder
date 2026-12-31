import { gunzipSync } from "fflate";
import loadGeometryFallback from "virtual:brickbuilder/geometry-fallback";
import { builderDatabase } from "@/storage/database";
import type { LibraryFile, PackagePayload } from "../parts/types";
import type { ImportedModel, ModelGeometryFile } from "./types";
import manifest from "./geometry-manifest.json";
import { resolveColor } from "./colors";
import { refreshModelColors } from "./model-colors";
import { createPauses } from "@/lib/time-slices";
import { checkGeometry } from "../engine/prepare-geometry";
import { compilePart, forgetCompiledParts, invalidateGeometry } from "../engine/ldraw-geometry";
import {
  MAPPING_LEGAL_DOCUMENT, PRINTED_GEOMETRY_LEGAL_DOCUMENT, resolvePartMapping,
} from "../parts/bricklink-evidence";
import { candidates, dependencies, inspectFile, normalizeReference, OFFICIAL, UNOFFICIAL } from "@workspace/ldraw-source";
import { findOnline, hashBytes, OnlineGeometry, type ResolveOptions } from "./online-geometry";
import type { RetrievalSnapshot } from "./types";
import { ensureCatalog, catalogManifest, getCatalogState } from "../catalog/client";
import { bundledGeometryPaths } from "./bundled-geometry";
import { baseGeometryFallback, printedGeometryReference } from "./geometry-fallback";

interface Snapshot {
  files: LibraryFile[];
  parts: { ldrawId: string; name: string; file: string }[];
  legalDocuments: PackagePayload["legalDocuments"];
}

export interface LocalGeometryAvailability {
  uniquePartCount: number;
  locallyAvailablePartCount: number;
  requiresOnlineLookupPartCount: number;
}

/**
 * Count referenced roots whose full geometry closure already exists in the
 * uploaded file, installed library, offline retrieval cache or bundled package.
 * This only reads local stores and the list of bundled files; it never unpacks
 * the package or contacts a server.
 */
export async function inspectLocalGeometryAvailability(
  references: string[],
  resources: Record<string, ModelGeometryFile> = Object.create(null),
): Promise<LocalGeometryAvailability> {
  const key = (reference: string) => {
    try { return normalizeReference(reference); } catch { return reference.toLowerCase(); }
  };
  const needed = [...new Set(references.map(key))];
  const available: Record<string, ModelGeometryFile> = Object.create(null);
  for (const file of Object.values(resources)) available[file.path] = file;
  for (const file of await builderDatabase.libraryFiles.toArray()) available[file.path] ??= file;
  const cached = await builderDatabase.geometrySnapshots.toArray();
  for (const snapshot of cached) for (const file of snapshot.files) {
    available[file.path] ??= file;
  }

  const bundled = await bundledGeometryPaths();
  const validatedCache = new Set<string>();
  const invalidCache = new Set<string>();
  const isComplete = async (path: string, chain: Set<string>, visited: Set<string>): Promise<boolean> => {
    if (chain.has(path) || chain.size > 48 || visited.size > 3000) return false;
    if (visited.has(path)) return true;
    const file = available[path];
    if (!file) return bundled.has(path);
    if (file.sha256 && !validatedCache.has(path)) {
      if (invalidCache.has(path)) return false;
      try {
        const bytes = new TextEncoder().encode(file.content);
        if (await hashBytes(bytes) !== file.sha256 || bytes.length !== file.byteLength) throw new Error("Cache-Prüfsumme ungültig.");
        const inspected = inspectFile(file.path, bytes, file.sourceUrl === `${UNOFFICIAL}${file.path}` ? UNOFFICIAL : OFFICIAL);
        if (inspected.sourceUrl !== file.sourceUrl || inspected.license !== file.license || inspected.author !== file.author) throw new Error("Cache-Herkunft ungültig.");
        validatedCache.add(path);
      } catch {
        invalidCache.add(path);
        return false;
      }
    }
    const nextChain = new Set(chain).add(path);
    try {
      for (const reference of dependencies(file.content)) {
        const child = candidates(reference).find(candidate => available[candidate] || bundled.has(candidate));
        if (!child || !await isComplete(child, nextChain, visited)) return false;
      }
    } catch {
      return false;
    }
    visited.add(path);
    return true;
  };

  let locallyAvailablePartCount = 0;
  for (const reference of needed) {
    try {
      const alternatives = [reference, printedGeometryReference(reference), baseGeometryFallback(reference)]
        .filter((candidate): candidate is string => Boolean(candidate));
      let complete = false;
      for (const candidate of [...new Set(alternatives)]) {
        const root = candidates(candidate).find(path => available[path] || bundled.has(path));
        if (root && await isComplete(root, new Set(), new Set())) {
          complete = true;
          break;
        }
      }
      if (complete) locallyAvailablePartCount++;
    } catch {
      // Invalid references cannot be confirmed as locally renderable.
    }
  }
  return {
    uniquePartCount: needed.length,
    locallyAvailablePartCount,
    requiresOnlineLookupPartCount: needed.length - locallyAvailablePartCount,
  };
}

export async function resolveGeometry(model: ImportedModel, options: ResolveOptions = {}): Promise<void> {
  if (typeof Worker !== "undefined") await ensureCatalog().catch(() => undefined);
  const managedIssues = new Set(["geometry-download", "missing-part", "geometry-invalid", "geometry-color",
    "missing-color", "missing-bl-color", "missing-bl-part", "ambiguous-bl-part", "textures", "geometry-cache", "geometry-cancelled",
    "geometry-fallback"]);
  model.issues = model.issues.filter(issue => !managedIssues.has(issue.code));
  // Files that an earlier pass of this import used are unchanged, only parts
  // that were drawn with another file can look different now.
  if (options.session?.compiled) forgetCompiledParts(model, Object.keys(model.geometryFallbacks ?? {}));
  else invalidateGeometry(model);
  model.geometryFallbacks = {};
  const pause = createPauses();
  const local = await builderDatabase.libraryFiles.toArray();
  const parts = await builderDatabase.libraryParts.toArray();
  const packages = await builderDatabase.partPackages.toArray();
  const cached = await builderDatabase.geometrySnapshots.toArray();
  const available: Record<string, ModelGeometryFile> = Object.create(null);
  for (const file of Object.values(model.resources)) available[file.path] = file;
  for (const file of local) available[file.path] ??= file;
  for (const cache of cached) for (const file of cache.files) {
    if (available[file.path]) continue;
    try {
      // Unchanged UTF-8 encoding preserves BOM/CRLF, so hashes still cover the acquired bytes.
      if (file.sha256) {
        const bytes = new TextEncoder().encode(file.content);
        if (await hashBytes(bytes) !== file.sha256 || bytes.length !== file.byteLength) throw new Error("Cache-Prüfsumme ungültig.");
        const inspected = inspectFile(file.path, bytes, file.sourceUrl === `${UNOFFICIAL}${file.path}` ? UNOFFICIAL : OFFICIAL);
        if (inspected.sourceUrl !== file.sourceUrl || inspected.license !== file.license || inspected.author !== file.author) throw new Error("Cache-Herkunft ungültig.");
      }
      available[file.path] = file;
    } catch {
      if (!model.issues.some(issue => issue.code === "geometry-cache")) model.issues.push({
        code: "geometry-cache", message: "Ein beschädigter Cache-Eintrag wurde nicht verwendet; Originalprojekte bleiben unverändert.",
      });
    }
  }
  const key = (ref: string) => { try { return normalizeReference(ref); } catch { return ref.toLowerCase(); } };
  const needed = [...new Set(model.instances.map(i => key(i.reference)))];
  let snapshot: Snapshot | undefined;
  let snapshotAttempt: Promise<void> | undefined;
  async function decodeSnapshot(bytes: Uint8Array): Promise<Snapshot> {
    if (bytes.length !== manifest.bytes) throw new Error("Paketgröße stimmt nicht.");
    const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
    if (Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("") !== manifest.sha256) {
      throw new Error("Prüfsumme stimmt nicht.");
    }
    return JSON.parse(new TextDecoder().decode(gunzipSync(bytes))) as Snapshot;
  }
  const loadSnapshot = () => snapshotAttempt ??= readSnapshot();
  async function readSnapshot() {
    try {
      snapshot = options.session?.snapshot as Snapshot | undefined;
      if (!snapshot) await fetchSnapshot();
      if (options.session) options.session.snapshot = snapshot;
      for (const file of snapshot!.files) available[file.path] ??= file;
    } catch (error) {
      model.issues.push({ code: "geometry-download", message: `Geometriepaket nicht verfügbar: ${error instanceof Error ? error.message : String(error)}. Fehlende Teile bleiben erhalten; Import später mit Netzwerk erneut versuchen.` });
    }
  }
  async function fetchSnapshot() {
    let networkError: unknown;
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}${manifest.url}`, { credentials: "same-origin", signal: options.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      snapshot = await decodeSnapshot(new Uint8Array(await response.arrayBuffer()));
    } catch (error) {
      if (options.signal?.aborted) throw error;
      networkError = error;
      try {
        const binary = atob(await loadGeometryFallback());
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
        snapshot = await decodeSnapshot(bytes);
      } catch (fallbackError) {
        throw new AggregateError([networkError, fallbackError], "Geometriepaket und freigegebener lokaler Ersatz konnten nicht geladen werden.");
      }
    }
  }
  if (needed.some(ref => {
    try { return !candidates(ref).some(path => available[path]); } catch { return false; }
  })) await loadSnapshot();
  const included = new Set<string>();
  const graph: Record<string, string[]> = Object.create(null);
  let completed = 0, prepared = 0;
  const online = new OnlineGeometry({
    ...options,
    onProgress: options.onProgress
      ? value => options.onProgress?.({ ...value, roots: Math.max(completed, prepared), total: needed.length })
      : undefined,
  });
  const downloaded = new Set<string>();
  const progress = (reference?: string) => options.onProgress?.({
    files: online.files, bytes: online.bytes, roots: Math.max(completed, prepared), total: needed.length, reference,
  });
  async function locate(reference: string): Promise<string> {
    const paths = candidates(reference);
    const found = paths.find(path => available[path]);
    if (found) return found;
    // A locally known root can still need a bundled primitive or subpart.
    await loadSnapshot();
    const bundled = paths.find(path => available[path]);
    if (bundled) return bundled;
    if (options.online === false || options.signal?.aborted) throw new Error("Keine lokale Geometrie verfügbar.");
    const file = await findOnline(reference, online);
    available[file.path] ??= file;
    downloaded.add(file.path);
    progress(reference);
    return file.path;
  }
  /**
   * Request every file that is missing locally side by side. The traversal below
   * decides one file at a time and then finds the answers already in `online`.
   */
  async function requestMissing(): Promise<void> {
    if (options.online === false || options.signal?.aborted) return;
    const files = new Map<string, ModelGeometryFile | undefined>();
    const children = (file: ModelGeometryFile) => {
      try { return dependencies(file.content).map(key); } catch { return []; }
    };
    const request = async (references: string[], isRoot: boolean): Promise<void> => {
      await Promise.all(references.map(async reference => {
        if (!files.has(reference)) {
          files.set(reference, undefined);
          let file: ModelGeometryFile | undefined;
          try {
            const local = () => candidates(reference).map(path => available[path]).find(Boolean);
            file = local();
            if (!file) {
              await loadSnapshot();
              file = local() ?? await findOnline(reference, online);
            }
          } catch { /* The traversal meets the same failure and reports it. */ }
          files.set(reference, file);
          if (file) await request(children(file), false);
        }
        if (isRoot) { prepared++; progress(reference); }
      }));
    };
    const complete = (reference: string, seen = new Set<string>()): boolean => {
      if (seen.has(reference)) return true;
      seen.add(reference);
      const file = files.get(reference);
      return !!file && children(file).every(child => complete(child, seen));
    };
    await request(needed, true);
    for (const alternative of [printedGeometryReference, baseGeometryFallback]) {
      const failed = needed.filter(reference => !complete(reference) &&
        ![printedGeometryReference(reference), baseGeometryFallback(reference)].some(other => other && files.has(key(other)) && complete(key(other))));
      await request(failed.flatMap(reference => alternative(reference) ?? []).map(key), false);
    }
  }
  async function collect(path: string, chain: string[], closure: Set<string>): Promise<void> {
    if (chain.includes(path) || chain.length > 48) throw new Error(`Zyklische/zu tiefe Geometrie: ${path}`);
    if (closure.has(path)) return;
    if (closure.size > 3000) throw new Error("Geometrie-Dateibudget überschritten.");
    const file = available[path];
    if (!file) throw new Error(`LDraw-Datei fehlt: ${path}`);
    graph[path] = [];
    await pause();
    for (const ref of dependencies(file.content)) {
      const child = await locate(ref);
      graph[path].push(child);
      await collect(child, [...chain, path], closure);
    }
    closure.add(path);
  }
  await requestMissing();
  for (const reference of needed) {
    let error: string | undefined;
    let usedFallback: string | undefined;
    let usedPrintedGeometry = false;
    try {
      const closure = new Set<string>();
      await collect(await locate(reference), [], closure);
      for (const path of closure) included.add(path);
    } catch (caught) {
      const originalError = caught instanceof Error ? caught.message : String(caught);
      const printed = printedGeometryReference(reference);
      const fallback = baseGeometryFallback(reference);
      const alternatives = [...new Set([printed, fallback].filter((candidate): candidate is string => Boolean(candidate)))];
      let fallbackFailure: string | undefined;
      for (const alternative of alternatives) {
        try {
          const closure = new Set<string>();
          await collect(await locate(alternative), [], closure);
          for (const path of closure) included.add(path);
          usedFallback = alternative;
          usedPrintedGeometry = alternative === printed;
          model.geometryFallbacks[key(reference)] = key(alternative);
          break;
        } catch (fallbackError) {
          fallbackFailure = `${alternative}: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`;
        }
      }
      if (!usedFallback) error = fallbackFailure
        ? `${originalError} geprüfte Alternative ${fallbackFailure}`
        : originalError;
    }
    completed++; progress(reference);
    const matching = model.instances.filter(i => key(i.reference) === reference);
    const entry = parts.find(p => `${p.ldrawId.toLowerCase()}.dat` === reference);
    const snapPart = snapshot?.parts.find(p => p.file === `parts/${reference}`);
    const mapping = resolvePartMapping(reference, parts, matching.flatMap(instance => instance.part.mapping?.candidates ?? []));
    const confirmed = mapping.status === "confirmed" ? mapping.candidates[0] : undefined;
    for (const instance of matching) {
      instance.part = {
        ...instance.part,
        ldrawId: instance.part.ldrawId,
        // Studio part namespace is not inferred from the LDraw filename.
        name: confirmed?.name ?? entry?.name ?? snapPart?.name,
        mapping,
        brickLinkId: confirmed?.brickLinkId,
        status: error ? "missing" : "resolved",
      };
    }
    if (mapping.status === "ambiguous") model.issues.push({
      code: "ambiguous-bl-part", reference, count: matching.length,
      message: `${reference}: widersprüchliche BrickLink-Nachweise (${[...new Set(mapping.candidates.map(c => c.brickLinkId))].join(", ")}). Keine Teilenummer ausgewählt; Varianten und Quellen im Zuordnungsbericht.`,
    });
    if (error) model.issues.push({ code: "missing-part", reference, count: matching.length, message: `${reference}: ${error}. Nicht gerendert, Quelldaten erhalten.` });
    if (usedFallback && !usedPrintedGeometry) model.issues.push({
      code: "geometry-fallback", reference, fallbackReference: usedFallback, count: matching.length,
      message: `${reference}: Unbedruckte Grundform ${usedFallback} wird angezeigt; Quelldaten und Teilenummer bleiben unverändert.`,
    });
  }
  model.resources = {
    ...model.resources,
    ...Object.fromEntries([...included].map(path => [path, available[path]])),
  };
  // Geometry compilation is part of validation, not a late canvas crash.
  const rejected = await checkGeometry(model, needed.filter(reference =>
    model.instances.some(instance => instance.part.status === "resolved" && key(instance.reference) === reference)));
  if (options.session) options.session.compiled = true;
  for (const reference of needed) {
    await pause();
    const instances = model.instances.filter(i => key(i.reference) === reference && i.part.status === "resolved");
    for (const code of new Set(instances.map(i => i.colorCode))) {
      try {
        const failure = rejected.get(reference);
        if (failure !== undefined) throw new Error(failure);
        const surfaces = compilePart(model, reference, code);
        if (!surfaces.some(surface => surface.positions.length)) throw new Error("Keine darstellbaren Flächen.");
        for (const surface of surfaces) {
          if (!resolveColor(surface.colorCode) && !instances.some(instance => instance.colorCode === surface.colorCode)) {
            model.issues.push({
              code: "geometry-color",
              reference: surface.colorCode,
              partReferences: [reference],
              count: instances.filter(instance => instance.colorCode === code).length,
              message: `Feste Geometriefarbe ${surface.colorCode} nicht zugeordnet; Warnfarbe Magenta.`,
            });
          }
        }
      } catch (error) {
        for (const instance of instances) instance.part.status = "missing";
        model.issues.push({ code: "geometry-invalid", reference, message: `${reference}: ${error instanceof Error ? error.message : String(error)}. Quelldaten erhalten, nicht gerendert.` });
      }
    }
  }
  let onlineLegal: Snapshot["legalDocuments"] = [];
  if (downloaded.size) {
    try { onlineLegal = await online.documents(); } catch { /* Failed legal validation never admits a downloaded file. */ }
  }
  model.legalDocuments = [...model.legalDocuments, ...cached.flatMap(p => p.legalDocuments),
    ...packages.flatMap(p => p.legalDocuments), ...(snapshot?.legalDocuments ?? []), ...onlineLegal,
    MAPPING_LEGAL_DOCUMENT,
    ...(needed.some(reference => printedGeometryReference(reference)) ? [PRINTED_GEOMETRY_LEGAL_DOCUMENT] : [])]
    .filter((doc, index, all) => all.findIndex(d =>
      d.name === doc.name && d.sourceUrl === doc.sourceUrl && d.content === doc.content) === index);
  refreshModelColors(model);
  if (getCatalogState().status === "ready" && !model.legalDocuments.some(document => document.name === `Rebrickable catalog ${catalogManifest.version}`)) {
    model.legalDocuments.push({ name: `Rebrickable catalog ${catalogManifest.version}`, sourceUrl: catalogManifest.termsUrl,
      content: `${catalogManifest.attribution}\nSnapshot SHA-256: ${catalogManifest.sha256}\n${JSON.stringify(catalogManifest.sources, null, 2)}` });
  }
  const unmapped = new Set(model.instances.filter(i => !i.part.brickLinkId).map(i => i.reference)).size;
  if (unmapped) model.issues.push({ code: "missing-bl-part", count: unmapped, message: `Für ${unmapped} Teilearten fehlt unserer App noch eine bestätigte BrickLink-Katalogzuordnung. Das bedeutet nicht, dass diese LEGO-Teile ungültig sind oder ihre LDraw-Geometrie fehlt. LDraw- und BrickLink-Teilenummern bleiben getrennt.` });
  if (Object.values(model.resources).some(f => /!TEXMAP/.test(f.content))) model.issues.push({ code: "textures", message: "LDraw-TEXMAP-Texturen werden nicht dargestellt; Basisflächen bleiben sichtbar." });
  if (options.signal?.aborted) model.issues.push({ code: "geometry-cancelled",
    message: "Nachladen abgebrochen. Geprüfte Teile und Originaldaten bleiben in der Vorschau; fehlende Teile können erneut geladen werden." });
  if (downloaded.size || snapshot) {
    // Only complete, compiled root closures enter the reusable cache, in one transaction.
    const valid = new Set<string>();
    const publicClosure = (path: string, seen = new Set<string>()): boolean => {
      if (seen.has(path)) return true;
      seen.add(path);
      const file = available[path];
      if (!file || file.license === "Project-source") return false;
      return dependencies(file.content).every(reference => {
        const child = candidates(reference).find(candidate => available[candidate]);
        return Boolean(child && publicClosure(child, seen));
      });
    };
    const roots = [...new Set(model.instances.filter(i => i.part.status === "resolved")
      .map(i => key(model.geometryFallbacks?.[key(i.reference)] ?? i.reference)))]
      .filter(root => {
        const path = candidates(root).find(path => available[path]);
        return Boolean(path && publicClosure(path));
      });
    const add = (path: string) => {
      if (valid.has(path)) return;
      valid.add(path);
      // Rebuild from complete compiled resources, not a later failed root's partial traversal.
      graph[path] = dependencies(available[path].content).map(reference => {
        const child = candidates(reference).find(candidate => available[candidate]);
        if (!child) throw new Error(`Geometrie fehlt: ${reference}`);
        return child;
      });
      for (const child of graph[path]) add(child);
    };
    for (const root of roots) {
      const path = candidates(root).find(path => available[path]);
      if (path) add(path);
    }
    if (valid.size && (snapshot || [...valid].some(path => downloaded.has(path)))) {
      const retrieval: RetrievalSnapshot = {
        version: 1, id: crypto.randomUUID(), createdAt: new Date().toISOString(), roots,
        graph: Object.fromEntries([...valid].map(path => [path, graph[path] ?? []])),
        files: await Promise.all([...valid].map(async path => {
          const file = available[path] as LibraryFile; // publicClosure excludes all project-source files.
          const bytes = new TextEncoder().encode(file.content);
          return { ...file, sha256: await hashBytes(bytes), byteLength: bytes.length };
        })), legalDocuments: model.legalDocuments,
      };
      model.retrievalSnapshots = [...(model.retrievalSnapshots ?? []), { ...retrieval, files: [] }];
      if (options.signal?.aborted) return;
      try {
        await builderDatabase.transaction("rw", builderDatabase.geometrySnapshots, async () => {
          options.signal?.throwIfAborted();
          await builderDatabase.geometrySnapshots.add(retrieval);
        });
      } catch (error) {
        model.issues.push({ code: "geometry-cache", message: `Offline-Cache konnte nicht gespeichert werden: ${error instanceof Error ? error.message : String(error)}. Originaldaten bleiben erhalten. Projekt erst nach erfolgreichem Speichern schließen.` });
      }
    }
  }
}
