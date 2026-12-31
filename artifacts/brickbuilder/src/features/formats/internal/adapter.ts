import { z } from "zod";
import { normalizeDocument, type BuilderDocument } from "@/features/editor/model";
import { compilePart } from "@/features/engine/ldraw-geometry";
import { mappingResultSchema } from "@/features/parts/mapping-schema";
import { inventorySchema, allocationSchema } from "@/features/inventory/types";
import { validateInventory } from "@/features/inventory/accounting";
import { instructionPlanSchema } from "@/features/instructions/types";
import { assemblyGroupSchema } from "@/features/editor/groups";
import { jointSettingSchema } from "@/features/editor/joint-types";
import { IO_GEOMETRY_LIMITS } from "../io/assemblies";
import { isKnownGeometryRemapping } from "../geometry-fallback";
import { decodeBase64, encodeBase64 } from "./base64";

const finite = z.number().finite().min(-1e9).max(1e9);
const legalDocument = z.object({
  name: z.string(), sourceUrl: z.string(), content: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(), byteLength: z.number().int().nonnegative().optional(),
  retrievedAt: z.string().optional(), retrievalSource: z.string().optional(),
});
const color = z.object({
  catalog: z.object({
    version: z.string(), status: z.enum(["confirmed", "ambiguous", "unknown"]),
    rebrickableIds: z.array(z.string()), brickLinkIds: z.array(z.number().int()),
    sources: z.array(z.string()).optional(),
  }).optional(),
  ldrawCode: z.string(), name: z.string(), hex: z.string().regex(/^#[0-9a-f]{6}$/i),
  alpha: z.number().min(0).max(255), brickLinkId: z.number().optional(), brickLinkName: z.string().optional(),
  studioId: z.string().optional(), source: z.string(),
}).passthrough();
const unit = z.union([z.literal(-1), z.literal(0), z.literal(1)]), shift = z.number().min(-100).max(100);
/** A quarter turn around the vertical axis and a small displacement. */
const studioFrame = z.tuple([unit, z.literal(0), unit, shift, z.literal(0), z.literal(1), z.literal(0), shift, unit, z.literal(0), unit, shift])
  .refine(m => m[0] === m[10] && m[2] === -m[8] && Math.abs(m[0]) + Math.abs(m[2]) === 1);
const MAX_ORIGINAL_BYTES = 32 * 1024 * 1024;
/** Base64 text. Older project files list every byte as a number. */
const originalBytes = z.unknown().transform((value, context) => {
  const bytes = typeof value === "string" && value.length <= Math.ceil(MAX_ORIGINAL_BYTES / 3) * 4 ? decodeBase64(value)
    : Array.isArray(value) && value.length <= MAX_ORIGINAL_BYTES &&
      value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255) ? Uint8Array.from(value as number[]) : null;
  if (bytes && bytes.length <= MAX_ORIGINAL_BYTES) return bytes;
  context.addIssue({ code: "custom", message: "Eingebettete Originaldatei ungültig oder zu groß." });
  return z.NEVER;
});
const schema = z.object({
  instructions: instructionPlanSchema.optional(),
  inventory: inventorySchema.optional(),
  groups: z.array(assemblyGroupSchema).max(10000).optional(),
  joints: z.array(jointSettingSchema).max(10000).optional(),
  schemaVersion: z.literal(1), id: z.string().min(1), name: z.string().max(256),
  createdAt: z.string(), updatedAt: z.string(), metadata: z.record(z.string(), z.unknown()),
  bricks: z.array(z.object({
    id: z.string(), type: z.enum(["brick-2x4", "brick-2x2", "brick-1x2"]),
    color: z.string().regex(/^#[0-9a-f]{6}$/i), x: finite, y: finite, z: finite, rotation: finite,
    tiltX: z.number().finite().min(-180).max(180).optional(),
    tiltZ: z.number().finite().min(-180).max(180).optional(),
  })).max(10000),
  imported: z.object({
    version: z.literal(1), format: z.enum(["io", "ldr", "mpd"]), sourceName: z.string(),
    edited: z.boolean().optional(),
    originalBytes,
      sourceText: z.string().max(16 * 1024 * 1024), root: z.string(),
    sections: z.record(z.string(), z.array(z.string())),
    geometryFallbacks: z.record(
      z.string().regex(/^[a-z0-9_ /.-]+\.dat$/i),
      z.string().regex(/^[a-z0-9_ /.-]+\.dat$/i),
    ).optional(),
    geometryFrames: z.record(z.string().regex(/^[a-z0-9_ /.-]+\.dat$/i), studioFrame).optional(),
    instances: z.array(z.object({
      id: z.string(), reference: z.string().max(240).regex(/^[a-z0-9_ /.-]+\.dat$/i), colorCode: z.string().regex(/^(?:\d+|0x2[0-9a-f]{6})$/i),
      matrix: z.tuple([finite, finite, finite, finite, finite, finite, finite, finite, finite, finite, finite, finite]),
      rotationY: z.number().finite().min(0).max(360).optional(),
      tiltX: z.number().finite().min(-180).max(180).optional(),
      tiltZ: z.number().finite().min(-180).max(180).optional(),
      controlRotation: z.tuple([
        z.number().finite().min(-180).max(180),
        z.number().finite().min(0).max(360),
        z.number().finite().min(-180).max(180),
      ]).optional(),
      rotationBaseMatrix: z.tuple([finite, finite, finite, finite, finite, finite, finite, finite, finite, finite, finite, finite]).optional(),
      rotationPivot: z.tuple([finite, finite, finite]).optional(),
      tiltBaseMatrix: z.tuple([finite, finite, finite, finite, finite, finite, finite, finite, finite, finite, finite, finite]).optional(),
      flex: z.object({
        version: z.literal(1),
        profile: z.enum(["hose-smooth", "hose-ribbed", "hose-pneumatic", "rope", "flex-axle"]),
        anchors: z.array(z.tuple([finite, finite, finite])).min(2).max(16),
        tension: z.number().finite().min(0).max(1),
        targetLengthLdu: z.number().finite().min(40).max(800).optional(),
        sagLdu: z.number().finite().min(-160).max(240).optional(),
        startCaps: z.array(z.object({
          reference: z.string(),
          colorCode: z.string(),
          localMatrix: z.tuple([finite, finite, finite, finite, finite, finite, finite, finite, finite, finite, finite, finite]),
          insetLdu: z.number().finite().min(0).max(200),
          perpendicular: z.boolean().optional(),
          mouthOffsetY: finite.optional(),
        })).optional(),
        endCaps: z.array(z.object({
          reference: z.string(),
          colorCode: z.string(),
          localMatrix: z.tuple([finite, finite, finite, finite, finite, finite, finite, finite, finite, finite, finite, finite]),
          insetLdu: z.number().finite().min(0).max(200),
          perpendicular: z.boolean().optional(),
          mouthOffsetY: finite.optional(),
        })).optional(),
        startTangent: z.tuple([finite, finite, finite]).optional(),
        endTangent: z.tuple([finite, finite, finite]).optional(),
      }).optional(),
      sourcePath: z.array(z.string()),
      allocation: allocationSchema.optional(),
      sourceOccurrence: z.array(z.number().int().nonnegative()).min(1).max(49).optional(),
      part: z.object({ ldrawId: z.string(), studioId: z.string().optional(), brickLinkId: z.string().optional(), name: z.string().optional(), mapping: mappingResultSchema.optional(), status: z.enum(["resolved", "missing"]) }),
      color: color.optional(),
    }).passthrough()).max(10000),
    issues: z.array(z.object({
      code: z.string(), message: z.string(), reference: z.string().optional(),
      fallbackReference: z.string().optional(), count: z.number().optional(),
    })),
    resources: z.record(z.string().regex(/^(parts|p)\/[a-z0-9_/-]+\.dat$/), z.object({
      path: z.string(), sourceUrl: z.string(), author: z.string(), license: z.enum(["CC-BY-4.0", "CC0-1.0", "Project-source"]),
      sourceArchivePath: z.string().optional(), content: z.string().max(IO_GEOMETRY_LIMITS.perFileBytes),
      sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(), byteLength: z.number().int().nonnegative().optional(),
      retrievedAt: z.string().optional(), retrievalSource: z.string().optional(),
    })),
    retrievalSnapshots: z.array(z.object({
      version: z.literal(1), id: z.string(), createdAt: z.string(), roots: z.array(z.string()),
      graph: z.record(z.string(), z.array(z.string())), files: z.array(z.never()).max(0),
      legalDocuments: z.array(legalDocument),
    })).optional(),
    legalDocuments: z.array(legalDocument),
  }).passthrough().optional(),
});
export function importInternal(bytes: Uint8Array): BuilderDocument {
  const parsed = schema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  validateInventory(parsed as BuilderDocument);
  if (parsed.instructions) {
    const steps = parsed.instructions.steps, partIds = steps.flatMap(step => step.partIds);
    if (new Set(steps.map(step => step.id)).size !== steps.length || new Set(partIds).size !== partIds.length) {
      throw new Error("Doppelte Schritte oder Teilezuordnungen in der Bauanleitung.");
    }
  }
  if (new Set(parsed.bricks.map(b => b.id)).size !== parsed.bricks.length) throw new Error("Doppelte Stein-IDs.");
  if (parsed.imported) {
    if (Object.keys(parsed.imported.resources).length > 4096) throw new Error("Zu viele Geometriedateien.");
    if (Object.values(parsed.imported.resources).reduce((n, f) => n + f.content.length, 0) > IO_GEOMETRY_LIMITS.totalBytes) throw new Error("Geometriedaten zu groß.");
    for (const [path, file] of Object.entries(parsed.imported.resources)) {
      if (file.path !== path) throw new Error("Geometriepfad und Quelldatei widersprechen sich.");
      // Meshes from Studio's model2.ldr share one archive file; the fragment names the section.
      const studioMesh = file.sourceArchivePath === "model2.ldr" && file.sourceUrl.startsWith("urn:brickbuilder:io:model2.ldr#");
      if (file.license === "Project-source" && !studioMesh && (!file.sourceArchivePath ||
          !/^CustomParts\/.+\.dat$/i.test(file.sourceArchivePath) || file.sourceArchivePath.includes("\\") ||
          file.sourceArchivePath.split("/").some(segment => segment === ".." || segment === ".") ||
          file.sourceUrl !== `urn:brickbuilder:io:${encodeURIComponent(file.sourceArchivePath)}`)) {
        throw new Error("Herkunft eingebetteter Projektgeometrie ungültig.");
      }
    }
    for (const instance of parsed.imported.instances) {
      if (instance.reference.split("/").includes("..") || instance.reference.startsWith("/")) throw new Error("Unsicherer Teilpfad.");
      const mapping = instance.part.mapping;
      if (mapping && (
        mapping.candidates.some(e => `${e.ldrawId}.dat` !== instance.reference.toLowerCase()) ||
        instance.part.brickLinkId !== (mapping.status === "confirmed" ? mapping.candidates[0].brickLinkId : undefined)
      )) throw new Error("Teilenummer und gespeicherte Nachweise widersprechen sich.");
    }
    if (new Set(parsed.imported.instances.map(instance => instance.id)).size !== parsed.imported.instances.length) {
      throw new Error("Doppelte importierte Teile-IDs.");
    }
    const sourceOccurrences = parsed.imported.instances
      .map(instance => instance.sourceOccurrence)
      .filter((occurrence): occurrence is number[] => Boolean(occurrence?.length))
      .map(occurrence => JSON.stringify(occurrence));
    if (new Set(sourceOccurrences).size !== sourceOccurrences.length) {
      throw new Error("Doppelte Vorkommenskennungen importierter Teile.");
    }
    if (parsed.imported.instances.some(instance => parsed.bricks.some(brick => brick.id === instance.id))) {
      throw new Error("Doppelte Teile-IDs.");
    }
    // An internal JSON import must be just as safe as an IO import before storage.
    const model = parsed.imported as NonNullable<BuilderDocument["imported"]>;
    for (const [reference, fallback] of Object.entries(model.geometryFallbacks ?? {})) {
      if (!isKnownGeometryRemapping(reference, fallback)) throw new Error("Ungültige Geometriezuordnung.");
    }
    for (const instance of model.instances) {
      if (instance.part.status === "resolved") compilePart(model, instance.reference, instance.colorCode);
    }
  }
  return normalizeDocument({ ...parsed, id: crypto.randomUUID() } as BuilderDocument);
}
export function exportInternal(document: BuilderDocument): Uint8Array {
  const imported = document.imported;
  const serializable = imported
    ? { ...document, imported: { ...imported, originalBytes: encodeBase64(imported.originalBytes) } }
    : document;
  return new TextEncoder().encode(JSON.stringify(serializable));
}
