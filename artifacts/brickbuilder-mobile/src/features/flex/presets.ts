import type { FlexPresetDefinition, FlexProfileId, FlexSpec } from "./types";

export const FLEX_MIN_LENGTH_LDU = 40;   // 2 studs
export const FLEX_MAX_LENGTH_LDU = 800;  // 40 studs
export const FLEX_MAX_ANCHORS = 16;

export const FLEX_PRESETS: Record<FlexProfileId, FlexPresetDefinition> = {
  "hose-smooth": {
    id: "hose-smooth",
    labelKey: "flex.profile.hoseSmooth",
    radiusLdu: 3.8,
    sides: 12,
    defaultLengthLdu: 160,
    defaultSagLdu: 0,
    defaultTension: 0.15,
    ldrawFallbackId: "75c08",
  },
  "hose-ribbed": {
    id: "hose-ribbed",
    labelKey: "flex.profile.hoseRibbed",
    radiusLdu: 4.9,
    innerRadiusLdu: 3.4,
    sides: 12,
    ribbed: true,
    defaultLengthLdu: 160,
    defaultSagLdu: 0,
    defaultTension: 0.15,
    ldrawFallbackId: "78c08",
  },
  "hose-pneumatic": {
    id: "hose-pneumatic",
    labelKey: "flex.profile.hosePneumatic",
    radiusLdu: 4.2,
    innerRadiusLdu: 2.2,
    sides: 12,
    hollowEnds: true,
    defaultLengthLdu: 200,
    defaultSagLdu: 6,
    defaultTension: 0.1,
    ldrawFallbackId: "5102c10",
  },
  rope: {
    id: "rope",
    labelKey: "flex.profile.rope",
    radiusLdu: 1.7,
    sides: 8,
    defaultLengthLdu: 200,
    defaultSagLdu: 22,
    defaultTension: 0.05,
    ldrawFallbackId: "63143",
  },
  "flex-axle": {
    id: "flex-axle",
    labelKey: "flex.profile.flexAxle",
    radiusLdu: 5.8,
    innerRadiusLdu: 2.1,
    sides: 12,
    crossAxle: true,
    defaultLengthLdu: 160,
    defaultSagLdu: 0,
    defaultTension: 0.2,
    ldrawFallbackId: "32200",
  },
};

export const FLEX_PROFILE_LIST: readonly FlexPresetDefinition[] = [
  FLEX_PRESETS["hose-smooth"],
  FLEX_PRESETS["hose-ribbed"],
  FLEX_PRESETS["hose-pneumatic"],
  FLEX_PRESETS.rope,
  FLEX_PRESETS["flex-axle"],
];

export const FLEX_QUICK_LENGTHS_STUDS = [4, 8, 12, 16, 20] as const;

export function createDefaultFlexSpec(profile: FlexProfileId = "hose-smooth"): FlexSpec {
  const preset = FLEX_PRESETS[profile];
  const half = preset.defaultLengthLdu / 2;
  const archY = profile === "rope" ? 0 : -24;
  return {
    version: 1,
    profile,
    anchors: [
      [-half, 0, 0],
      [0, archY, 0],
      [half, 0, 0],
    ],
    tension: preset.defaultTension,
    sagLdu: preset.defaultSagLdu,
  };
}
