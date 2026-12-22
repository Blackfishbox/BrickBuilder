import { FLEX_MAX_ANCHORS, FLEX_MAX_LENGTH_LDU, FLEX_MIN_LENGTH_LDU } from "./presets";
import type { FlexAnchor, FlexPathPreset, FlexProfileId, FlexSpec } from "./types";

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundLdu(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeTangent(v: FlexAnchor | null | undefined): FlexAnchor | undefined {
  if (!v) return undefined;
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(len) || len < 1e-4) return undefined;
  return [
    Math.round((v[0] / len) * 10000) / 10000,
    Math.round((v[1] / len) * 10000) / 10000,
    Math.round((v[2] / len) * 10000) / 10000,
  ];
}

export function moveFlexAnchor(
  spec: FlexSpec,
  index: number,
  position: FlexAnchor,
  endpointTangent?: FlexAnchor | null,
): FlexSpec {
  if (index < 0 || index >= spec.anchors.length) return spec;
  const anchors = spec.anchors.map((anchor, idx) =>
    idx === index ? [roundLdu(position[0]), roundLdu(position[1]), roundLdu(position[2])] as FlexAnchor : anchor,
  );
  const next: FlexSpec = { ...spec, anchors };
  if (endpointTangent !== undefined) {
    const normalized = normalizeTangent(endpointTangent);
    if (index === 0) {
      if (normalized) next.startTangent = normalized;
      else delete next.startTangent;
    } else if (index === spec.anchors.length - 1) {
      if (normalized) next.endTangent = normalized;
      else delete next.endTangent;
    }
  }
  return next;
}

export function nudgeFlexAnchor(spec: FlexSpec, index: number, delta: FlexAnchor): FlexSpec {
  const current = spec.anchors[index];
  if (!current) return spec;
  return moveFlexAnchor(spec, index, [
    current[0] + delta[0],
    current[1] + delta[1],
    current[2] + delta[2],
  ]);
}

export function insertFlexAnchor(spec: FlexSpec, afterIndex?: number): { spec: FlexSpec; insertedIndex: number } {
  if (spec.anchors.length >= FLEX_MAX_ANCHORS || spec.anchors.length < 2) {
    return { spec, insertedIndex: Math.min(afterIndex ?? 0, spec.anchors.length - 1) };
  }
  let segmentIndex = afterIndex;
  if (segmentIndex === undefined || segmentIndex < 0 || segmentIndex >= spec.anchors.length - 1) {
    // Pick the longest segment when no valid segment index was given.
    let bestIndex = 0;
    let bestDistSq = -1;
    for (let i = 0; i < spec.anchors.length - 1; i++) {
      const a = spec.anchors[i], b = spec.anchors[i + 1];
      const d = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 + (b[2] - a[2]) ** 2;
      if (d > bestDistSq) { bestDistSq = d; bestIndex = i; }
    }
    segmentIndex = bestIndex;
  }
  const a = spec.anchors[segmentIndex];
  const b = spec.anchors[segmentIndex + 1];
  const midpoint: FlexAnchor = [
    roundLdu((a[0] + b[0]) * 0.5),
    roundLdu((a[1] + b[1]) * 0.5),
    roundLdu((a[2] + b[2]) * 0.5),
  ];
  const anchors = [
    ...spec.anchors.slice(0, segmentIndex + 1),
    midpoint,
    ...spec.anchors.slice(segmentIndex + 1),
  ];
  return { spec: { ...spec, anchors }, insertedIndex: segmentIndex + 1 };
}

export function removeFlexAnchor(spec: FlexSpec, index: number): { spec: FlexSpec; nextSelected: number } {
  if (spec.anchors.length <= 2 || index < 0 || index >= spec.anchors.length) {
    return { spec, nextSelected: clamp(index, 0, Math.max(0, spec.anchors.length - 1)) };
  }
  const anchors = spec.anchors.filter((_, idx) => idx !== index);
  return {
    spec: { ...spec, anchors },
    nextSelected: clamp(index - 1, 0, anchors.length - 1),
  };
}

export function setFlexProfile(spec: FlexSpec, profile: FlexProfileId): FlexSpec {
  return { ...spec, profile };
}

export function setFlexTension(spec: FlexSpec, tension: number): FlexSpec {
  return { ...spec, tension: Math.round(clamp(tension, 0, 1) * 100) / 100 };
}

export function setFlexSag(spec: FlexSpec, sagLdu: number): FlexSpec {
  return { ...spec, sagLdu: roundLdu(clamp(sagLdu, -160, 240)) };
}

export function setFlexTargetLength(spec: FlexSpec, targetLengthLdu: number | undefined): FlexSpec {
  if (targetLengthLdu === undefined || !Number.isFinite(targetLengthLdu)) {
    const { targetLengthLdu: _removed, ...rest } = spec;
    return rest;
  }
  return {
    ...spec,
    targetLengthLdu: roundLdu(clamp(targetLengthLdu, FLEX_MIN_LENGTH_LDU, FLEX_MAX_LENGTH_LDU)),
  };
}

export function reverseFlexAnchors(spec: FlexSpec): FlexSpec {
  return {
    ...spec,
    anchors: [...spec.anchors].reverse(),
    startCaps: spec.endCaps,
    endCaps: spec.startCaps,
    startTangent: spec.endTangent,
    endTangent: spec.startTangent,
  };
}

export function applyFlexPathPreset(spec: FlexSpec, preset: FlexPathPreset): FlexSpec {
  if (spec.anchors.length < 2) return spec;
  const start = spec.anchors[0];
  const end = spec.anchors[spec.anchors.length - 1];
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const dz = end[2] - start[2];
  const span = Math.hypot(dx, dy, dz) || 120;
  const count = preset === "s-curve"
    ? Math.max(4, spec.anchors.length)
    : Math.max(3, spec.anchors.length);

  if (preset === "straight") {
    const anchors: FlexAnchor[] = [];
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      anchors.push([
        roundLdu(start[0] + dx * t),
        roundLdu(start[1] + dy * t),
        roundLdu(start[2] + dz * t),
      ]);
    }
    return { ...spec, anchors, sagLdu: 0 };
  }
  if (preset === "arch") {
    const rise = Math.max(24, span * 0.28);
    const anchors: FlexAnchor[] = [];
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      const lift = 4 * t * (1 - t) * rise;
      anchors.push([
        roundLdu(start[0] + dx * t),
        roundLdu(start[1] + dy * t - lift),
        roundLdu(start[2] + dz * t),
      ]);
    }
    return { ...spec, anchors, sagLdu: 0 };
  }
  // s-curve: smooth lateral S-wave preserving at least 4 (or current) anchors
  const lateral = Math.max(20, span * 0.2);
  const perpX = Math.hypot(dx, dz) > 1e-3 ? -dz / Math.hypot(dx, dz) : 0;
  const perpZ = Math.hypot(dx, dz) > 1e-3 ? dx / Math.hypot(dx, dz) : 1;
  const anchors: FlexAnchor[] = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const wave = Math.sin(t * Math.PI * 2) * lateral;
    anchors.push([
      roundLdu(start[0] + dx * t + perpX * wave),
      roundLdu(start[1] + dy * t),
      roundLdu(start[2] + dz * t + perpZ * wave),
    ]);
  }
  return { ...spec, anchors, sagLdu: 0 };
}
