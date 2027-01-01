import { Color } from "three";

/** Outline of the new parts, the same in the step view and in the PDF. */
export const INSTRUCTION_ACTIVE_COLOR = "#e32620";

/** Matches the construction-step highlight colors without changing source colors. */
export function instructionDisplayColor(source: Color, active: boolean): Color {
  return active ? source : source.lerp(new Color("#ffffff"), 0.1);
}
