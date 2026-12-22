import { candidates } from "@workspace/ldraw-source";
import { referenceLine } from "../formats/ldraw/parser";
import { geometryReferenceFor } from "../formats/geometry-fallback";
import type { ImportedModel, ModelGeometryFile } from "../formats/types";
import { reuseGeometryCache } from "./ldraw-geometry";

const versions = new WeakMap<ModelGeometryFile, {
  id: number; content: string; license: ModelGeometryFile["license"]; sha256?: string; children: string[];
}>();
let nextVersion = 0;
/** File identities are stabilized inside a project worker before signing dependencies. */
export function collisionSourceSignature(model: ImportedModel, reference: string): string {
  const visited = new Set<string>(), dependencies: (string | number)[] = [model.format];
  const pending = [geometryReferenceFor(model, reference)];
  while (pending.length) {
    const ref = pending.pop()!;
    let path: string | undefined;
    try { path = candidates(ref).find(path => Object.hasOwn(model.resources, path)); } catch { /* Missing source below. */ }
    if (!path) { dependencies.push(`missing:${ref}`); continue; }
    if (visited.has(path)) continue;
    visited.add(path);
    const file = model.resources[path];
    let version = versions.get(file);
    if (!version || version.content !== file.content || version.license !== file.license || version.sha256 !== file.sha256) {
      const children: string[] = [];
      for (const line of file.content.split(/\r?\n/)) if (/^\s*1\s/.test(line)) {
        try { children.push(referenceLine(line).reference); } catch { /* Compiler owns malformed geometry diagnostics. */ }
      }
      version = { id: ++nextVersion, content: file.content, license: file.license, sha256: file.sha256, children };
      versions.set(file, version);
    }
    dependencies.push(path, version.id);
    pending.push(...version.children);
  }
  return JSON.stringify(dependencies);
}

/** Structured cloning must not make every unchanged file look newly acquired. */
export function stabilizeCollisionSources(previous: ImportedModel | undefined, next: ImportedModel | undefined) {
  if (!previous || !next) return;
  const old = previous.resources, incoming = next.resources;
  let same = Object.keys(old).length === Object.keys(incoming).length;
  for (const [path, file] of Object.entries(incoming)) {
    const prior = old[path];
    if (prior && prior.content === file.content && prior.license === file.license && prior.sha256 === file.sha256) incoming[path] = prior;
    else same = false;
  }
  if (same) next.resources = old;
  reuseGeometryCache(previous, next);
}
