import { Matrix4, Vector3 } from "three";
import { FLEX_MAX_LENGTH_LDU, FLEX_MIN_LENGTH_LDU, FLEX_PRESETS } from "./presets";
import type { FlexAffine, FlexAnchor, FlexEndCap, FlexLengthMetrics, FlexSpec } from "./types";

/**
 * Right-handed orthonormal anchor frame in LDU with +Z pointing inward along the hose tangent.
 * Shared between original end-cap extraction (detect.ts) and live LDraw emission (geometry.ts).
 */
export function buildAnchorFrame(origin: Vector3, inwardTangent: Vector3): Matrix4 {
  const z = inwardTangent.lengthSq() > 1e-8 ? inwardTangent.clone().normalize() : new Vector3(1, 0, 0);
  const ref = Math.abs(z.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const x = new Vector3().crossVectors(ref, z).normalize();
  const y = new Vector3().crossVectors(z, x).normalize();
  return new Matrix4().set(
    x.x, y.x, z.x, origin.x,
    x.y, y.y, z.y, origin.y,
    x.z, y.z, z.z, origin.z,
    0, 0, 0, 1,
  );
}

/**
 * Right-handed orthonormal anchor frame for perpendicular end caps (such as string end studs)
 * whose connector socket faces along +Y (opposite `upDir`) while the flex body exits
 * horizontally along +Z (perpendicular to `upDir`).
 */
export function buildPerpendicularAnchorFrame(
  origin: Vector3,
  inwardHint: Vector3,
  upDir: Vector3,
): Matrix4 {
  const up = upDir.lengthSq() > 1e-8 ? upDir.clone().normalize() : new Vector3(0, -1, 0);
  const y = up.clone().negate();
  const projected = inwardHint.clone().addScaledVector(up, -inwardHint.dot(up));
  let z: Vector3;
  if (projected.lengthSq() > 1e-8) {
    z = projected.normalize();
  } else {
    const fallback = Math.abs(up.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 0, 1);
    z = fallback.addScaledVector(up, -fallback.dot(up)).normalize();
  }
  const x = new Vector3().crossVectors(y, z).normalize();
  return new Matrix4().set(
    x.x, y.x, z.x, origin.x,
    x.y, y.y, z.y, origin.y,
    x.z, y.z, z.z, origin.z,
    0, 0, 0, 1,
  );
}

export function affineToMatrix4(m: FlexAffine): Matrix4 {
  return new Matrix4().set(
    m[0], m[1], m[2], m[3],
    m[4], m[5], m[6], m[7],
    m[8], m[9], m[10], m[11],
    0, 0, 0, 1,
  );
}

export function matrix4ToAffine(mat: Matrix4): FlexAffine {
  const e = mat.elements;
  return [
    e[0], e[4], e[8], e[12],
    e[1], e[5], e[9], e[13],
    e[2], e[6], e[10], e[14],
  ];
}

function trimPolyline(points: Vector3[], startInset: number, endInset: number): Vector3[] {
  if (points.length < 2 || (startInset <= 0.1 && endInset <= 0.1)) return points;
  const cumulative: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    cumulative.push(cumulative[i - 1] + points[i].distanceTo(points[i - 1]));
  }
  const total = cumulative[cumulative.length - 1];
  if (total <= startInset + endInset + 4) return points;

  const sampleAt = (dist: number): Vector3 => {
    const clamped = Math.max(0, Math.min(total, dist));
    for (let i = 1; i < cumulative.length; i++) {
      if (cumulative[i] >= clamped - 1e-6) {
        const seg = cumulative[i] - cumulative[i - 1];
        const t = seg > 1e-6 ? (clamped - cumulative[i - 1]) / seg : 0;
        return points[i - 1].clone().lerp(points[i], t);
      }
    }
    return points[points.length - 1].clone();
  };

  const lo = Math.max(0, startInset);
  const hi = Math.min(total, total - endInset);
  const trimmed: Vector3[] = [sampleAt(lo)];
  for (let i = 1; i < points.length - 1; i++) {
    if (cumulative[i] > lo + 0.5 && cumulative[i] < hi - 0.5) {
      trimmed.push(points[i].clone());
    }
  }
  trimmed.push(sampleAt(hi));
  return trimmed;
}

function emitEndCapLinesWithFrame(caps: readonly FlexEndCap[], frame: Matrix4): string[] {
  return caps.map(cap => {
    const world = frame.clone().multiply(affineToMatrix4(cap.localMatrix));
    const m = matrix4ToAffine(world);
    // LDraw type 1: 1 <color> x y z a b c d e f g h i <file>
    return `1 ${cap.colorCode} ${fmt(m[3])} ${fmt(m[7])} ${fmt(m[11])} ${fmt(m[0])} ${fmt(m[1])} ${fmt(m[2])} ${fmt(m[4])} ${fmt(m[5])} ${fmt(m[6])} ${fmt(m[8])} ${fmt(m[9])} ${fmt(m[10])} ${cap.reference}`;
  });
}

function perpendicularExitTangent(
  origin: Vector3,
  neighbor: Vector3,
  upHint?: FlexAnchor,
): FlexAnchor {
  const up = upHint ? toVec(upHint) : new Vector3(0, -1, 0);
  const frame = buildPerpendicularAnchorFrame(origin, neighbor.clone().sub(origin), up);
  return [frame.elements[8], frame.elements[9], frame.elements[10]];
}

const EPS = 1e-6;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function toVec(anchor: FlexAnchor): Vector3 {
  return new Vector3(anchor[0], anchor[1], anchor[2]);
}

function hermitePoint(p1: Vector3, m1: Vector3, p2: Vector3, m2: Vector3, t: number): Vector3 {
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  return p1.clone().multiplyScalar(h00)
    .addScaledVector(m1, h10)
    .addScaledVector(p2, h01)
    .addScaledVector(m2, h11);
}

function polylineLength(points: readonly Vector3[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    length += points[i].distanceTo(points[i - 1]);
  }
  return length;
}

function sampleRawCurve(
  anchors: readonly FlexAnchor[],
  tension: number,
  subdivisionsPerSegment: number,
  startTangent?: FlexAnchor,
  endTangent?: FlexAnchor,
): Vector3[] {
  const pts = anchors.map(toVec);
  if (pts.length < 2) return pts;
  const s = (1 - clamp(tension, 0, 1)) * 0.5;
  const result: Vector3[] = [];
  const count = pts.length - 1;
  for (let i = 0; i < count; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const segLen = Math.max(10, p2.distanceTo(p1));
    let m1 = p2.clone().sub(p0).multiplyScalar(s);
    let m2 = p3.clone().sub(p1).multiplyScalar(s);
    if (i === 0 && startTangent) {
      const dir = toVec(startTangent);
      if (dir.lengthSq() > EPS) m1 = dir.normalize().multiplyScalar(segLen * 0.65);
    }
    if (i === count - 1 && endTangent) {
      const dir = toVec(endTangent);
      if (dir.lengthSq() > EPS) m2 = dir.normalize().multiplyScalar(-segLen * 0.65);
    }
    const steps = Math.max(2, subdivisionsPerSegment);
    for (let step = 0; step < steps; step++) {
      if (i > 0 && step === 0) continue;
      result.push(hermitePoint(p1, m1, p2, m2, step / steps));
    }
  }
  result.push(pts[pts.length - 1].clone());
  return result;
}

function applySagAndTargetLength(points: Vector3[], sagLdu: number, targetLengthLdu?: number): Vector3[] {
  if (points.length < 2) return points;
  const n = points.length - 1;
  const start = points[0];
  const end = points[n];
  const chord = end.clone().sub(start);
  // Choose a sag direction: downward (+Y in LDraw), or +X if the curve is nearly vertical.
  const horizontalSpan = Math.hypot(chord.x, chord.z);
  const sagDir = horizontalSpan > 1e-2 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);

  const withSag = (base: readonly Vector3[], extraSag: number): Vector3[] => {
    if (Math.abs(extraSag) < 1e-4) return base.map(p => p.clone());
    return base.map((point, index) => {
      const u = index / n;
      const weight = 4 * u * (1 - u);
      return point.clone().addScaledVector(sagDir, extraSag * weight);
    });
  };

  let current = withSag(points, sagLdu);
  if (targetLengthLdu === undefined || !Number.isFinite(targetLengthLdu)) return current;

  const target = clamp(targetLengthLdu, FLEX_MIN_LENGTH_LDU, FLEX_MAX_LENGTH_LDU);
  const currentLen = polylineLength(current);
  if (Math.abs(currentLen - target) <= 0.25) return current;

  if (target > currentLen) {
    // Increase natural slack/sag via binary search while keeping endpoints fixed.
    let lo = 0;
    let hi = Math.max(20, target - currentLen);
    while (polylineLength(withSag(current, hi)) < target && hi < target * 2) {
      hi *= 2;
    }
    for (let iter = 0; iter < 16; iter++) {
      const mid = (lo + hi) * 0.5;
      if (polylineLength(withSag(current, mid)) < target) lo = mid;
      else hi = mid;
    }
    return withSag(current, (lo + hi) * 0.5);
  }

  // Target is shorter than the current curve: first tighten toward the chord,
  // and if the chord itself exceeds target, scale uniformly around the midpoint.
  const chordLen = start.distanceTo(end);
  if (chordLen <= target) {
    const blend = (alpha: number): Vector3[] => current.map((point, index) => {
      const u = index / n;
      const linear = start.clone().lerp(end, u);
      return linear.lerp(point, alpha);
    });
    let lo = 0;
    let hi = 1;
    for (let iter = 0; iter < 16; iter++) {
      const mid = (lo + hi) * 0.5;
      if (polylineLength(blend(mid)) < target) lo = mid;
      else hi = mid;
    }
    return blend((lo + hi) * 0.5);
  }

  const center = start.clone().add(end).multiplyScalar(0.5);
  const scale = chordLen > EPS ? target / chordLen : 1;
  return current.map((_, index) => {
    const u = index / n;
    const linear = start.clone().lerp(end, u);
    return center.clone().addScaledVector(linear.sub(center), scale);
  });
}

/**
 * Detect whether an end cap's connector axis (+Y of the subfile) is perpendicular
 * to the flex body (+Z of the anchor frame), including legacy saved specs that
 * predate the explicit `perpendicular` flag.
 */
export function isPerpendicularCap(cap: FlexEndCap, profile?: FlexSpec["profile"]): boolean {
  if (cap.perpendicular !== undefined) return cap.perpendicular;
  if (profile && profile !== "rope") return false;
  const m = cap.localMatrix;
  const len = Math.hypot(m[1], m[5], m[9]);
  return len > 1e-6 && Math.abs(m[9] / len) < 0.3;
}

/** Sample the smooth 3D centerline in local LDU coordinates. */
export function sampleFlexCurve(spec: FlexSpec, subdivisionsPerSegment?: number): Vector3[] {
  const anchors = spec.anchors.length >= 2 ? spec.anchors : [[0, 0, 0], [80, 0, 0]] as FlexAnchor[];
  const preset = FLEX_PRESETS[spec.profile] ?? FLEX_PRESETS["hose-smooth"];
  const subs = subdivisionsPerSegment ?? (preset.ribbed ? 10 : 8);
  const startPerp = Boolean(spec.startCaps?.some(cap => isPerpendicularCap(cap, spec.profile)));
  const endPerp = Boolean(spec.endCaps?.some(cap => isPerpendicularCap(cap, spec.profile)));
  const startCurveTangent = startPerp
    ? perpendicularExitTangent(toVec(anchors[0]), toVec(anchors[1]), spec.startTangent)
    : spec.startTangent;
  const endCurveTangent = endPerp
    ? perpendicularExitTangent(toVec(anchors[anchors.length - 1]), toVec(anchors[anchors.length - 2]), spec.endTangent)
    : spec.endTangent;
  const raw = sampleRawCurve(anchors, spec.tension, subs, startCurveTangent, endCurveTangent);
  return applySagAndTargetLength(raw, spec.sagLdu ?? 0, spec.targetLengthLdu);
}

/** Measure the effective centerline length in LDU, studs, and millimeters. */
export function measureFlexLength(spec: FlexSpec): FlexLengthMetrics {
  const ldu = polylineLength(sampleFlexCurve(spec));
  return {
    ldu,
    studs: ldu / 20,
    mm: ldu * 0.4,
  };
}

function crossSectionOffsets(profileId: FlexSpec["profile"], ringIndex: number, ringCount: number): [number, number][] {
  const preset = FLEX_PRESETS[profileId] ?? FLEX_PRESETS["hose-smooth"];
  const isEndCapZone = ringIndex <= 1 || ringIndex >= ringCount - 2;

  if (preset.crossAxle) {
    // 12-vertex Technic (+) cross-section.
    const r = preset.radiusLdu;
    const w = preset.innerRadiusLdu ?? 2.1;
    return [
      [w, w], [r, w], [r, -w], [w, -w],
      [w, -r], [-w, -r], [-w, -w], [-r, -w],
      [-r, w], [-w, w], [-w, r], [w, r],
    ];
  }

  const sides = preset.sides;
  let radius = preset.radiusLdu;
  if (preset.ribbed) {
    radius = isEndCapZone
      ? preset.radiusLdu * 0.96
      : ringIndex % 2 === 0
        ? preset.radiusLdu
        : (preset.innerRadiusLdu ?? preset.radiusLdu * 0.72);
  } else if (preset.id === "rope" && isEndCapZone) {
    radius = preset.radiusLdu * 1.45;
  }

  const coords: [number, number][] = [];
  for (let i = 0; i < sides; i++) {
    const angle = (i / sides) * Math.PI * 2;
    coords.push([Math.cos(angle) * radius, Math.sin(angle) * radius]);
  }
  return coords;
}

function fmt(n: number): string {
  const rounded = Math.abs(n) < 1e-4 ? 0 : Math.round(n * 1000) / 1000;
  return String(rounded);
}

/**
 * Generate a self-contained LDraw .dat mesh in local LDU using twist-free
 * parallel-transport frames. Uses color 16 so the instance can be recolored
 * natively across WebGL, software rendering, PDFs, photo and LDraw exports.
 */
export function buildFlexLDrawContent(spec: FlexSpec, partName: string): string {
  const rawPoints = sampleFlexCurve(spec);
  const preset = FLEX_PRESETS[spec.profile] ?? FLEX_PRESETS["hose-smooth"];
  const lines: string[] = [
    `0 BrickBuilder Flexible ${preset.id}`,
    `0 Name: ${partName}`,
    "0 Author: BrickBuilder Flex-Tool",
    "0 !LDRAW_ORG Part",
    "0 BFC CERTIFY CCW",
  ];
  if (rawPoints.length < 2) return lines.join("\n");

  const startPerp = Boolean(spec.startCaps?.some(cap => isPerpendicularCap(cap, spec.profile)));
  const endPerp = Boolean(spec.endCaps?.some(cap => isPerpendicularCap(cap, spec.profile)));

  const startInwardHint = spec.anchors.length >= 2
    ? toVec(spec.anchors[1]).sub(toVec(spec.anchors[0]))
    : rawPoints[1].clone().sub(rawPoints[0]);
  const endInwardHint = spec.anchors.length >= 2
    ? toVec(spec.anchors[spec.anchors.length - 2]).sub(toVec(spec.anchors[spec.anchors.length - 1]))
    : rawPoints[rawPoints.length - 2].clone().sub(rawPoints[rawPoints.length - 1]);

  let startFrame: Matrix4;
  let startDir: Vector3;
  let startFrameY: Vector3;
  if (startPerp) {
    const up = spec.startTangent ? toVec(spec.startTangent) : new Vector3(0, -1, 0);
    startFrame = buildPerpendicularAnchorFrame(rawPoints[0], startInwardHint, up);
    startFrameY = new Vector3(startFrame.elements[4], startFrame.elements[5], startFrame.elements[6]);
    startDir = new Vector3(startFrame.elements[8], startFrame.elements[9], startFrame.elements[10]);
  } else {
    startDir = (spec.startTangent
      ? toVec(spec.startTangent)
      : rawPoints[1].clone().sub(rawPoints[0]));
    if (startDir.lengthSq() > EPS) startDir.normalize();
    startFrame = buildAnchorFrame(rawPoints[0], startDir);
    startFrameY = new Vector3(startFrame.elements[4], startFrame.elements[5], startFrame.elements[6]);
  }

  let endFrame: Matrix4;
  let endDir: Vector3;
  let endFrameY: Vector3;
  if (endPerp) {
    const up = spec.endTangent ? toVec(spec.endTangent) : new Vector3(0, -1, 0);
    endFrame = buildPerpendicularAnchorFrame(rawPoints[rawPoints.length - 1], endInwardHint, up);
    endFrameY = new Vector3(endFrame.elements[4], endFrame.elements[5], endFrame.elements[6]);
    endDir = new Vector3(endFrame.elements[8], endFrame.elements[9], endFrame.elements[10]);
  } else {
    endDir = (spec.endTangent
      ? toVec(spec.endTangent)
      : rawPoints[rawPoints.length - 2].clone().sub(rawPoints[rawPoints.length - 1]));
    if (endDir.lengthSq() > EPS) endDir.normalize();
    endFrame = buildAnchorFrame(rawPoints[rawPoints.length - 1], endDir);
    endFrameY = new Vector3(endFrame.elements[4], endFrame.elements[5], endFrame.elements[6]);
  }

  const startCapLen = spec.startCaps?.length ? Math.max(...spec.startCaps.map(c => c.insetLdu)) : 0;
  const endCapLen = spec.endCaps?.length ? Math.max(...spec.endCaps.map(c => c.insetLdu)) : 0;
  const startMouthOffsetY = spec.startCaps?.find(c => c.mouthOffsetY !== undefined)?.mouthOffsetY ?? 0;
  const endMouthOffsetY = spec.endCaps?.find(c => c.mouthOffsetY !== undefined)?.mouthOffsetY ?? 0;

  if (spec.startCaps?.length) {
    lines.push(...emitEndCapLinesWithFrame(spec.startCaps, startFrame));
  }
  if (spec.endCaps?.length) {
    lines.push(...emitEndCapLinesWithFrame(spec.endCaps, endFrame));
  }

  // When rigid end caps are present, start/end the flexible tube at each cap's mouth
  // with a short straight collar inside the cap hole so the hose exits dead-center
  // out of the cap opening instead of poking through the side wall on tight bends.
  let points: Vector3[];
  if (startCapLen > 0.1 || endCapLen > 0.1 || Math.abs(startMouthOffsetY) > 0.1 || Math.abs(endMouthOffsetY) > 0.1) {
    const bodyAnchors = spec.anchors.map(a => [...a] as FlexAnchor);
    const pStart = rawPoints[0].clone().addScaledVector(startFrameY, startMouthOffsetY);
    const pEnd = rawPoints[rawPoints.length - 1].clone().addScaledVector(endFrameY, endMouthOffsetY);
    const mouthStart = pStart.clone().addScaledVector(startDir, startCapLen);
    const mouthEnd = pEnd.clone().addScaledVector(endDir, endCapLen);
    if (startCapLen > 0.1 || Math.abs(startMouthOffsetY) > 0.1) {
      bodyAnchors[0] = [mouthStart.x, mouthStart.y, mouthStart.z];
    }
    if (endCapLen > 0.1 || Math.abs(endMouthOffsetY) > 0.1) {
      bodyAnchors[bodyAnchors.length - 1] = [mouthEnd.x, mouthEnd.y, mouthEnd.z];
    }
    const subs = preset.ribbed ? 10 : 8;
    const bodyRaw = sampleRawCurve(
      bodyAnchors,
      spec.tension,
      subs,
      startCapLen > 0.1 || startPerp ? [startDir.x, startDir.y, startDir.z] : spec.startTangent,
      endCapLen > 0.1 || endPerp ? [endDir.x, endDir.y, endDir.z] : spec.endTangent,
    );
    const bodyPoints = applySagAndTargetLength(bodyRaw, spec.sagLdu ?? 0, spec.targetLengthLdu);
    points = [];
    if (startCapLen > 0.1) {
      points.push(pStart.clone().addScaledVector(startDir, Math.max(0, startCapLen - 4)));
    }
    points.push(...bodyPoints);
    if (endCapLen > 0.1) {
      points.push(pEnd.clone().addScaledVector(endDir, Math.max(0, endCapLen - 4)));
    }
  } else {
    points = rawPoints;
  }
  if (points.length < 2) return lines.join("\n");

  // Compute tangents at each sample point.
  const tangents: Vector3[] = points.map((_, i) => {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const dir = next.clone().sub(prev);
    if (dir.lengthSq() < EPS) return new Vector3(1, 0, 0);
    return dir.normalize();
  });

  // Initialize a twist-free parallel-transport (Bishop) frame.
  const normals: Vector3[] = [];
  const binormals: Vector3[] = [];
  const t0 = tangents[0];
  const ref = Math.abs(t0.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  let n = new Vector3().crossVectors(t0, ref).normalize();
  let b = new Vector3().crossVectors(t0, n).normalize();
  normals.push(n);
  binormals.push(b);

  for (let i = 1; i < points.length; i++) {
    const prevT = tangents[i - 1];
    const currT = tangents[i];
    const axis = new Vector3().crossVectors(prevT, currT);
    const sinA = axis.length();
    if (sinA > 1e-6) {
      axis.divideScalar(sinA);
      const angle = Math.atan2(sinA, clamp(prevT.dot(currT), -1, 1));
      n = n.clone().applyAxisAngle(axis, angle).normalize();
    } else {
      n = n.clone();
    }
    // Re-orthogonalize against currT.
    n.addScaledVector(currT, -n.dot(currT));
    if (n.lengthSq() < EPS) {
      const fallback = Math.abs(currT.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
      n = new Vector3().crossVectors(currT, fallback).normalize();
    } else {
      n.normalize();
    }
    b = new Vector3().crossVectors(currT, n).normalize();
    normals.push(n);
    binormals.push(b);
  }

  // Build vertex rings.
  const rings: Vector3[][] = points.map((center, ringIdx) => {
    const offsets = crossSectionOffsets(spec.profile, ringIdx, points.length);
    const ni = normals[ringIdx];
    const bi = binormals[ringIdx];
    return offsets.map(([u, v]) =>
      center.clone().addScaledVector(ni, u).addScaledVector(bi, v),
    );
  });

  // Side quads.
  for (let i = 0; i < rings.length - 1; i++) {
    const r0 = rings[i];
    const r1 = rings[i + 1];
    const sides = r0.length;
    for (let s = 0; s < sides; s++) {
      const next = (s + 1) % sides;
      const a = r0[s], b0 = r0[next], c = r1[next], d = r1[s];
      lines.push(
        `4 16 ${fmt(a.x)} ${fmt(a.y)} ${fmt(a.z)} ${fmt(b0.x)} ${fmt(b0.y)} ${fmt(b0.z)} ${fmt(c.x)} ${fmt(c.y)} ${fmt(c.z)} ${fmt(d.x)} ${fmt(d.y)} ${fmt(d.z)}`,
      );
    }
    // Ribbed rings and end caps get crisp LDraw line edges.
    if (preset.ribbed && i % 2 === 0 && i > 0 && i < rings.length - 1) {
      for (let s = 0; s < sides; s++) {
        const next = (s + 1) % sides;
        const a = r0[s], b0 = r0[next];
        lines.push(`2 24 ${fmt(a.x)} ${fmt(a.y)} ${fmt(a.z)} ${fmt(b0.x)} ${fmt(b0.y)} ${fmt(b0.z)}`);
      }
    }
  }

  // End cap triangles and rim edges at start and end.
  const addCap = (center: Vector3, ring: Vector3[], flip: boolean) => {
    const sides = ring.length;
    for (let s = 0; s < sides; s++) {
      const next = (s + 1) % sides;
      const p1 = flip ? ring[next] : ring[s];
      const p2 = flip ? ring[s] : ring[next];
      lines.push(
        `3 16 ${fmt(center.x)} ${fmt(center.y)} ${fmt(center.z)} ${fmt(p1.x)} ${fmt(p1.y)} ${fmt(p1.z)} ${fmt(p2.x)} ${fmt(p2.y)} ${fmt(p2.z)}`,
      );
      lines.push(
        `2 24 ${fmt(ring[s].x)} ${fmt(ring[s].y)} ${fmt(ring[s].z)} ${fmt(ring[next].x)} ${fmt(ring[next].y)} ${fmt(ring[next].z)}`,
      );
    }
  };
  addCap(points[0], rings[0], true);
  addCap(points[points.length - 1], rings[rings.length - 1], false);

  return lines.join("\n");
}
