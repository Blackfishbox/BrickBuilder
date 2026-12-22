import type { MessageId } from "@/i18n/messages";

export type FlexProfileId =
  | "hose-smooth"
  | "hose-ribbed"
  | "hose-pneumatic"
  | "rope"
  | "flex-axle";

export type FlexAnchor = [number, number, number];

export type FlexPathPreset = "straight" | "arch" | "s-curve";

export type FlexAffine = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

/** Preserved original LDraw subfile end cap attached to a flexible part's start or end anchor. */
export interface FlexEndCap {
  reference: string;
  colorCode: string;
  /** Row-major 3x4 transform relative to the anchor's tangent frame (+Z pointing inward along the hose). */
  localMatrix: FlexAffine;
  /** Inward extent in LDU from the anchor point so the flexible body joins cleanly inside the cap. */
  insetLdu: number;
  /** True when the cap's connector axis (+Y) is perpendicular to the flex body (e.g. string end studs like 71149k01.dat). */
  perpendicular?: boolean;
  /** Optional offset in LDU along the anchor frame's +Y axis where the flex body exits a perpendicular cap. */
  mouthOffsetY?: number;
}

/** Parametric description of a bendable hose, rope, or flex axle in local LDU. */
export interface FlexSpec {
  version: 1;
  profile: FlexProfileId;
  /** Ordered control points in local LDU (at least 2). */
  anchors: FlexAnchor[];
  /** Curve tension in [0, 1]: 0 = smooth spline, 1 = straight segments. */
  tension: number;
  /** Optional target physical length in LDU; undefined means free length. */
  targetLengthLdu?: number;
  /** Optional downward sag in LDU (+Y in LDraw points downward). */
  sagLdu?: number;
  /** Preserved original LDraw end-cap subfiles at the start anchor (index 0). */
  startCaps?: FlexEndCap[];
  /** Preserved original LDraw end-cap subfiles at the end anchor (last index). */
  endCaps?: FlexEndCap[];
  /** Optional unit tangent (in local LDU, pointing inward along the hose) locking the start end straight onto a snapped stud/connector. */
  startTangent?: FlexAnchor;
  /** Optional unit tangent (in local LDU, pointing inward along the hose) locking the end straight onto a snapped stud/connector. */
  endTangent?: FlexAnchor;
}

export interface FlexLengthMetrics {
  ldu: number;
  studs: number;
  mm: number;
}

export interface FlexPresetDefinition {
  id: FlexProfileId;
  labelKey: MessageId;
  radiusLdu: number;
  innerRadiusLdu?: number;
  sides: number;
  ribbed?: boolean;
  crossAxle?: boolean;
  hollowEnds?: boolean;
  defaultLengthLdu: number;
  defaultSagLdu: number;
  defaultTension: number;
  ldrawFallbackId: string;
  brickLinkId?: string;
  ldrawPartName: string;
}
