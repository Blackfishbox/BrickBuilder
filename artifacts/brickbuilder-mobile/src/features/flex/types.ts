import type { MessageId } from "@/i18n/messages";

export type FlexProfileId =
  | "hose-smooth"
  | "hose-ribbed"
  | "hose-pneumatic"
  | "rope"
  | "flex-axle";

export type FlexAnchor = [number, number, number];

export type FlexPathPreset = "straight" | "arch" | "s-curve";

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
}
