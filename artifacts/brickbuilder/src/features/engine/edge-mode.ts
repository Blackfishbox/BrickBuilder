export type EdgeMode = "off" | "thin" | "thin-white";

export const EDGE_MODES: readonly EdgeMode[] = ["off", "thin", "thin-white"];

export function readEdgeModePreference(value: string | null): EdgeMode {
  // Keep the previous third mode for existing installations, but map it to
  // the replacement thin-white mode.
  if (value === "thick" || value === "true" || value === "thin-white") return "thin-white";
  if (value === "thin") return "thin";
  return "off";
}
