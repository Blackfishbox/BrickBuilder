import { candidates } from "@workspace/ldraw-source";
import { referenceLine } from "../formats/ldraw/parser";
import { geometryReferenceFor, studioFrameFor } from "../formats/geometry-fallback";
import type { ImportedModel, ModelGeometryFile } from "../formats/types";
import { reuseGeometryCache } from "./ldraw-geometry";

const versions = new WeakMap<ModelGeometryFile, {
  id: string; content: string; license: ModelGeometryFile["license"]; sha256?: string; children: string[];
}>();

/** 64-bit content fingerprint. Equal content keeps its fingerprint across
 * workers and app starts, so stored results can be matched to a model. */
export function contentHash(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return [a, b].map(n => (n >>> 0).toString(16).padStart(8, "0")).join("");
}

/** Fingerprint of all geometry a part depends on. */
export function collisionSourceSignature(model: ImportedModel, reference: string): string {
  const visited = new Set<string>(), dependencies: string[] = [model.format];
  const frame = studioFrameFor(model, reference);
  if (frame) dependencies.push(`frame:${frame}`);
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
      version = { id: contentHash(JSON.stringify([file.content, file.license, file.sha256])), content: file.content, license: file.license, sha256: file.sha256, children };
      versions.set(file, version);
    }
    dependencies.push(path, version.id);
    pending.push(...version.children);
  }
  return contentHash(JSON.stringify(dependencies));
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
