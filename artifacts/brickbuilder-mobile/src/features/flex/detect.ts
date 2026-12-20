import { Box3 } from "three";
import { localPartBounds } from "@/features/engine/stacking";
import type { ImportedInstance, ImportedModel } from "@/features/formats/types";
import { FLEX_PRESETS } from "./presets";
import type { FlexAnchor, FlexProfileId, FlexSpec } from "./types";

const FLEX_ID_PATTERNS: readonly { pattern: RegExp; profile: FlexProfileId }[] = [
  { pattern: /^78c\d+/i, profile: "hose-ribbed" },
  { pattern: /^73590/i, profile: "hose-smooth" },
  { pattern: /^75c\d+/i, profile: "hose-smooth" },
  { pattern: /^76\d{2,}/i, profile: "hose-smooth" },
  { pattern: /^5102c?\d*/i, profile: "hose-pneumatic" },
  { pattern: /^21825|^21826|^21827|^21828|^21829|^21830|^21831/i, profile: "hose-pneumatic" },
  { pattern: /^6314[123]|^x77|^x127|^14226|^56823|^60676|^bb0?\d*string/i, profile: "rope" },
  { pattern: /^32200|^32199|^32235|^32580|^32201|^32202/i, profile: "flex-axle" },
  { pattern: /^27965|^2630|^55668|^57539/i, profile: "hose-smooth" },
];

const FLEX_NAME_PATTERNS: readonly { pattern: RegExp; profile: FlexProfileId }[] = [
  { pattern: /\b(ribbed|rippen)\b/i, profile: "hose-ribbed" },
  { pattern: /\b(pneumatic|pneumatik)\b/i, profile: "hose-pneumatic" },
  { pattern: /\b(rope|string|cord|cable|whip|lasso|seil|schnur|kabel)\b/i, profile: "rope" },
  { pattern: /\b(flex\s*axle|flexible\s*axle|flex-?achse)\b/i, profile: "flex-axle" },
  { pattern: /\b(hose|flexible|flex|tube|schlauch)\b/i, profile: "hose-smooth" },
];

export function detectFlexProfile(instance: ImportedInstance): FlexProfileId | null {
  if (instance.flex) return instance.flex.profile;
  const ids = [
    instance.part.ldrawId,
    instance.part.brickLinkId,
    instance.part.studioId,
    instance.reference.replace(/\.dat$/i, ""),
  ].filter((value): value is string => Boolean(value));

  for (const rawId of ids) {
    const id = rawId.trim().toLowerCase();
    for (const rule of FLEX_ID_PATTERNS) {
      if (rule.pattern.test(id)) return rule.profile;
    }
  }

  const name = instance.part.name ?? "";
  if (name) {
    for (const rule of FLEX_NAME_PATTERNS) {
      if (rule.pattern.test(name)) return rule.profile;
    }
  }
  return null;
}

const inferredFlexCache = new WeakMap<
  ImportedInstance,
  { resources: ImportedModel["resources"] | undefined; spec: FlexSpec | null }
>();

/**
 * Derive an initial FlexSpec from an existing library/imported flexible part
 * (such as 73590c01a) using its real local LDU bounding box so the anchors
 * match its actual length and orientation.
 */
export function resolveFlexSpecForInstance(
  model: ImportedModel | undefined,
  instance: ImportedInstance | null | undefined,
): FlexSpec | null {
  if (!instance) return null;
  if (instance.flex) return instance.flex;
  const cached = inferredFlexCache.get(instance);
  if (cached && cached.resources === model?.resources) return cached.spec;
  const profile = detectFlexProfile(instance);
  if (!profile) {
    inferredFlexCache.set(instance, { resources: model?.resources, spec: null });
    return null;
  }

  const preset = FLEX_PRESETS[profile];
  let start: FlexAnchor = [-preset.defaultLengthLdu / 2, 0, 0];
  let mid: FlexAnchor = [0, 0, 0];
  let end: FlexAnchor = [preset.defaultLengthLdu / 2, 0, 0];

  if (model) {
    try {
      const box: Box3 = localPartBounds(model, instance.reference);
      if (!box.isEmpty()) {
        const dx = box.max.x - box.min.x;
        const dy = box.max.y - box.min.y;
        const dz = box.max.z - box.min.z;
        const cx = (box.min.x + box.max.x) * 0.5;
        const cy = (box.min.y + box.max.y) * 0.5;
        const cz = (box.min.z + box.max.z) * 0.5;
        const round = (v: number) => Math.round(v * 100) / 100;
        if (dx >= dy && dx >= dz && dx > 1) {
          start = [round(box.min.x), round(cy), round(cz)];
          mid = [round(cx), round(cy), round(cz)];
          end = [round(box.max.x), round(cy), round(cz)];
        } else if (dz >= dx && dz >= dy && dz > 1) {
          start = [round(cx), round(cy), round(box.min.z)];
          mid = [round(cx), round(cy), round(cz)];
          end = [round(cx), round(cy), round(box.max.z)];
        } else if (dy > 1) {
          start = [round(cx), round(box.min.y), round(cz)];
          mid = [round(cx), round(cy), round(cz)];
          end = [round(cx), round(box.max.y), round(cz)];
        }
      }
    } catch {
      // Fall back to default length if geometry is not yet compiled.
    }
  }

  const spec: FlexSpec = {
    version: 1,
    profile,
    anchors: [start, mid, end],
    tension: preset.defaultTension,
    sagLdu: 0,
  };
  inferredFlexCache.set(instance, { resources: model?.resources, spec });
  return spec;
}
