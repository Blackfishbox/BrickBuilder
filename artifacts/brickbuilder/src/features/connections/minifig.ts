import type { Connector } from "./types";

/**
 * Studio places minifigure limbs up to about 0.4 LDU away from the exact LDraw
 * joint position, so these joints need more room than other connections.
 */
export const MINIFIG_TOLERANCE = 0.5;

export type MinifigJoint = "shoulder" | "wrist" | "hip";

const round = (connector: Connector, radius: number) =>
  connector.family === "cylinder" && connector.sections[0]?.shape === "R" && connector.sections[0].radius === radius;
const from = (connector: Connector, path: RegExp) => path.test(connector.evidence.path);

/** Identify a minifigure joint by the part files that describe both of its sides. */
export function minifigJoint(a: Connector, b: Connector): MinifigJoint | null {
  if (a.gender === b.gender) return null;
  const male = a.gender === "M" ? a : b, female = a.gender === "M" ? b : a;
  if (round(male, 5) && round(female, 5) && from(female, /^parts\/s\/973s\d+\.dat$/)) return "shoulder";
  if (round(male, 2.5) && round(female, 2.5) && from(male, /^parts\/(s\/)?3820[a-z0-9]*\.dat$/) &&
    from(female, /^parts\/(s\/)?381[89][a-z0-9]*\.dat$/)) return "wrist";
  if (round(male, 3) && round(female, 3) && male.length === 8 && female.length === 8 &&
    from(male, /^parts\/s\/3815[a-z]*s\d+\.dat$/) && from(female, /^parts\/s\/381[67][a-z]*s\d+\.dat$/)) return "hip";
  return null;
}
