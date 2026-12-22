import { Box3, Matrix4, Vector3 } from "three";
import { localPartBounds } from "@/features/engine/stacking";
import type { ImportedInstance, ImportedModel } from "@/features/formats/types";
import { affineToMatrix4, buildAnchorFrame, buildPerpendicularAnchorFrame, matrix4ToAffine } from "./geometry";
import { FLEX_PRESETS } from "./presets";
import type { FlexAffine, FlexAnchor, FlexEndCap, FlexProfileId, FlexSpec } from "./types";

const FLEX_ID_PATTERNS: readonly { pattern: RegExp; profile: FlexProfileId }[] = [
  { pattern: /^78c\d+|^71819$|^71917$|^71923$|^7194[4-9]$|^7195[12]$|^71986$|^72039$|^72504$|^72706$|^72853$|^57719$|^43675$|^33763$|^23397$|^22900$|^22678$/i, profile: "hose-ribbed" },
  { pattern: /^73590/i, profile: "hose-smooth" },
  { pattern: /^75c\d+/i, profile: "hose-smooth" },
  { pattern: /^7625[024]$|^7626[03]$|^7627[0679]$|^7628[01239]$|^76307$|^76324$|^76348$|^76389$/i, profile: "hose-smooth" },
  { pattern: /^5102c?\d*|^2176[167]|^21825|^21826|^21827|^21828|^21829|^21830|^21831|^2183[3579]/i, profile: "hose-pneumatic" },
  { pattern: /^6314[123]|^76384$|^75924$|^76065$|^71149$|^14225$|^x77|^x127|^14226|^56823|^60676|^bb0?\d*string/i, profile: "rope" },
  { pattern: /^32200|^32199|^32235|^32580|^32201|^32202/i, profile: "flex-axle" },
  { pattern: /^27965|^2630|^55668|^57539/i, profile: "hose-smooth" },
];

const FLEX_NAME_PATTERNS: readonly { pattern: RegExp; profile: FlexProfileId }[] = [
  { pattern: /\b(ribbed|corrugated|rippen)\b/i, profile: "hose-ribbed" },
  { pattern: /\b(pneumatic|pneumatik)\b/i, profile: "hose-pneumatic" },
  { pattern: /\b(rope|string|cord|cable|whip|peitsche|lasso|seil|schnur|kabel)\b/i, profile: "rope" },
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

interface ParsedSubfile {
  colorCode: string;
  matrix: FlexAffine;
  reference: string;
}

function findResourceContent(model: ImportedModel, reference: string): string | null {
  const normalized = reference.trim().replace(/\\/g, "/").toLowerCase();
  const candidates = [normalized, `parts/${normalized}`, `p/${normalized}`];
  for (const key of candidates) {
    if (Object.hasOwn(model.resources, key)) return model.resources[key].content;
  }
  for (const [key, res] of Object.entries(model.resources)) {
    const lower = key.toLowerCase();
    if (lower === normalized || lower.endsWith(`/${normalized}`)) return res.content;
  }
  return null;
}

function parseSubfiles(content: string): ParsedSubfile[] {
  const result: ParsedSubfile[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const parts = rawLine.trim().split(/\s+/);
    if (parts.length < 15 || parts[0] !== "1") continue;
    const nums = parts.slice(2, 14).map(Number);
    if (nums.some(n => !Number.isFinite(n))) continue;
    const [x, y, z, a, b, c, d, e, f, g, h, i] = nums;
    const reference = parts.slice(14).join(" ");
    result.push({
      colorCode: parts[1],
      matrix: [a, b, c, x, d, e, f, y, g, h, i, z],
      reference,
    });
  }
  return result;
}

/**
 * Extract original LDraw end-cap subfiles (such as the tabless ends on 73590c01a)
 * relative to the start and end anchor frames so they stay visually identical when bent.
 */
function extractOriginalEndCaps(
  model: ImportedModel,
  reference: string,
  start: FlexAnchor,
  end: FlexAnchor,
): { startCaps?: FlexEndCap[]; endCaps?: FlexEndCap[]; startAnchor?: FlexAnchor; endAnchor?: FlexAnchor } {
  let currentRef = reference;
  let parentMatrix = new Matrix4();
  let subfiles: ParsedSubfile[] = [];
  for (let depth = 0; depth < 3; depth++) {
    const content = findResourceContent(model, currentRef);
    if (!content) return {};
    subfiles = parseSubfiles(content);
    if (subfiles.length === 1) {
      parentMatrix = parentMatrix.clone().multiply(affineToMatrix4(subfiles[0].matrix));
      currentRef = subfiles[0].reference;
      continue;
    }
    break;
  }
  if (subfiles.length < 2) return {};

  const startVec = new Vector3(...start);
  const endVec = new Vector3(...end);
  const axis = endVec.clone().sub(startVec);
  const span = axis.length();
  if (span < 10) return {};
  axis.divideScalar(span);

  const origStartInv = buildAnchorFrame(startVec, axis).invert();
  const origEndInv = buildAnchorFrame(endVec, axis.clone().negate()).invert();

  // First pass: measure every subfile along the hose axis and identify repeated
  // middle body segments (e.g. ribbed hose rings) so they are never misclassified as end caps.
  const measured = subfiles.map(sub => {
    const subMat = parentMatrix.clone().multiply(affineToMatrix4(sub.matrix));
    let minT = Infinity;
    let maxT = -Infinity;
    const corners: Vector3[] = [];
    try {
      const box = localPartBounds(model, sub.reference);
      if (!box.isEmpty()) {
        for (const bx of [box.min.x, box.max.x]) {
          for (const by of [box.min.y, box.max.y]) {
            for (const bz of [box.min.z, box.max.z]) {
              const p = new Vector3(bx, by, bz).applyMatrix4(subMat);
              corners.push(p);
              const t = p.clone().sub(startVec).dot(axis);
              if (t < minT) minT = t;
              if (t > maxT) maxT = t;
            }
          }
        }
      }
    } catch {
      const origin = new Vector3(0, 0, 0).applyMatrix4(subMat);
      corners.push(origin);
      const t = origin.clone().sub(startVec).dot(axis);
      minT = t;
      maxT = t;
    }
    return { sub, subMat, minT, maxT, corners, key: sub.reference.trim().toLowerCase() };
  });

  const middleBodyRefs = new Set<string>();
  const middlePoints: Vector3[] = [];
  for (const item of measured) {
    if (!Number.isFinite(item.minT) || !Number.isFinite(item.maxT)) continue;
    if (item.minT > span * 0.18 && item.maxT < span * 0.82) {
      middleBodyRefs.add(item.key);
      if (item.corners.length > 0) {
        const box = new Box3().setFromPoints(item.corners);
        middlePoints.push(box.getCenter(new Vector3()));
      }
    }
  }
  const middleCenter = middlePoints.length > 0
    ? middlePoints.reduce((acc, p) => acc.add(p), new Vector3()).divideScalar(middlePoints.length)
    : null;

  const startCaps: FlexEndCap[] = [];
  const endCaps: FlexEndCap[] = [];
  let startAnchor: FlexAnchor | undefined;
  let endAnchor: FlexAnchor | undefined;
  const round = (v: number) => Math.round(v * 100) / 100;

  for (const { sub, subMat, minT, maxT, corners, key } of measured) {
    if (!Number.isFinite(minT) || !Number.isFinite(maxT)) continue;
    if (middleBodyRefs.has(key)) continue;
    const len = maxT - minT;
    if (len > span * 0.42) continue;

    const subY = new Vector3(subMat.elements[4], subMat.elements[5], subMat.elements[6]);
    const hasSubY = subY.lengthSq() > 1e-6;
    if (hasSubY) subY.normalize();
    const isPerpendicular = hasSubY && Math.abs(subY.dot(axis)) < 0.3;

    if (minT <= span * 0.12 && maxT <= span * 0.42) {
      if (isPerpendicular && corners.length > 0) {
        const capBox = new Box3().setFromPoints(corners);
        const capCenter = capBox.getCenter(new Vector3());
        let maxY = -Infinity;
        let maxInward = -Infinity;
        for (const c of corners) {
          const yProj = c.dot(subY);
          if (yProj > maxY) maxY = yProj;
        }
        const socketCenter = capCenter.clone().addScaledVector(subY, maxY - capCenter.dot(subY));
        for (const c of corners) {
          const inward = c.clone().sub(socketCenter).dot(axis);
          if (inward > maxInward) maxInward = inward;
        }
        const upDir = subY.clone().negate();
        const perpFrame = buildPerpendicularAnchorFrame(socketCenter, axis, upDir);
        const mouthY = middleCenter
          ? middleCenter.clone().sub(socketCenter).dot(subY)
          : capCenter.clone().sub(socketCenter).dot(subY);
        startAnchor ??= [round(socketCenter.x), round(socketCenter.y), round(socketCenter.z)];
        startCaps.push({
          reference: sub.reference,
          colorCode: sub.colorCode,
          localMatrix: matrix4ToAffine(perpFrame.clone().invert().multiply(subMat)),
          insetLdu: Math.max(0, round(maxInward - 2)),
          perpendicular: true,
          mouthOffsetY: round(mouthY),
        });
      } else {
        startCaps.push({
          reference: sub.reference,
          colorCode: sub.colorCode,
          localMatrix: matrix4ToAffine(origStartInv.clone().multiply(subMat)),
          insetLdu: Math.max(0, round(maxT - 2)),
        });
      }
    } else if (maxT >= span * 0.88 && minT >= span * 0.58) {
      if (isPerpendicular && corners.length > 0) {
        const capBox = new Box3().setFromPoints(corners);
        const capCenter = capBox.getCenter(new Vector3());
        let maxY = -Infinity;
        let maxInward = -Infinity;
        const inwardAxis = axis.clone().negate();
        for (const c of corners) {
          const yProj = c.dot(subY);
          if (yProj > maxY) maxY = yProj;
        }
        const socketCenter = capCenter.clone().addScaledVector(subY, maxY - capCenter.dot(subY));
        for (const c of corners) {
          const inward = c.clone().sub(socketCenter).dot(inwardAxis);
          if (inward > maxInward) maxInward = inward;
        }
        const upDir = subY.clone().negate();
        const perpFrame = buildPerpendicularAnchorFrame(socketCenter, inwardAxis, upDir);
        const mouthY = middleCenter
          ? middleCenter.clone().sub(socketCenter).dot(subY)
          : capCenter.clone().sub(socketCenter).dot(subY);
        endAnchor ??= [round(socketCenter.x), round(socketCenter.y), round(socketCenter.z)];
        endCaps.push({
          reference: sub.reference,
          colorCode: sub.colorCode,
          localMatrix: matrix4ToAffine(perpFrame.clone().invert().multiply(subMat)),
          insetLdu: Math.max(0, round(maxInward - 2)),
          perpendicular: true,
          mouthOffsetY: round(mouthY),
        });
      } else {
        endCaps.push({
          reference: sub.reference,
          colorCode: sub.colorCode,
          localMatrix: matrix4ToAffine(origEndInv.clone().multiply(subMat)),
          insetLdu: Math.max(0, round(span - minT - 2)),
        });
      }
    }
  }

  return {
    ...(startCaps.length ? { startCaps } : {}),
    ...(endCaps.length ? { endCaps } : {}),
    ...(startAnchor ? { startAnchor } : {}),
    ...(endAnchor ? { endAnchor } : {}),
  };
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

  const caps = model ? extractOriginalEndCaps(model, instance.reference, start, end) : {};
  const resolvedStart = caps.startAnchor ?? start;
  const resolvedEnd = caps.endAnchor ?? end;
  const spec: FlexSpec = {
    version: 1,
    profile,
    anchors: [resolvedStart, mid, resolvedEnd],
    tension: preset.defaultTension,
    sagLdu: 0,
    ...(caps.startCaps ? { startCaps: caps.startCaps } : {}),
    ...(caps.endCaps ? { endCaps: caps.endCaps } : {}),
  };
  inferredFlexCache.set(instance, { resources: model?.resources, spec });
  return spec;
}
