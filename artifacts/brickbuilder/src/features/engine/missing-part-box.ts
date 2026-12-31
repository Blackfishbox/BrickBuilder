import type { ImportedInstance, ImportedModel } from "../formats/types";
import { compilePart, type Surface } from "./ldraw-geometry";

/** Half sizes and center in LDU: a stud is 20 wide, a brick 24 high, a plate 8. */
interface PartBox { center: [number, number, number]; half: [number, number, number] }

const box = (x: number, y: number, z: number, centerY = y / 2): PartBox =>
  ({ center: [0, centerY, 0], half: [x / 2, y / 2, z / 2] });
/** Part names without a usable size stand for one stud. */
const UNKNOWN = box(20, 24, 20);
const LONGEST = 48;
/** Opacity of a box, from 0 to 255: it must not pass for the real part. */
const MISSING_PART_ALPHA = 90;

/**
 * Rough size of a part whose geometry is missing, read from its name. Names of
 * LDraw and Rebrickable give the size in studs, the first number runs along z.
 */
export function missingPartBox(name = ""): PartBox {
  const text = name.toLowerCase().replaceAll("×", "x");
  const number = (part?: string) => part?.includes("/")
    ? Number(part.split("/")[0]) / Math.max(1, Number(part.split("/")[1])) : Number(part?.replace(",", ".") ?? 0);
  const studs = (part?: string) => Math.max(0.2, Math.min(LONGEST, number(part))) * 20;

  const tyre = /(\d+)\s*\/\s*(\d+)\s*x\s*(\d+)/.exec(text);
  if (/\bty?i?re\b/.test(text) && tyre) {
    // Width in millimeters, height of the side in percent of it, diameter of the rim.
    const width = number(tyre[1]), diameter = Math.min(200, number(tyre[3]) + 2 * width * number(tyre[2]) / 100);
    return box(diameter * 2.5, diameter * 2.5, Math.min(200, width) * 2.5, 0);
  }
  if (/\bgear\b/.test(text)) {
    // One tooth of a technic gear adds 2.5 LDU to its diameter.
    const teeth = number(/(\d+)[\s-]*tooth/.exec(text)?.[1] ?? "16");
    const diameter = Math.min(200, Math.max(20, teeth * 2.5 + 5));
    return box(diameter, diameter, 20, 0);
  }
  const size = /(\d+(?:[.,]\d+)?)\s*x\s*(\d+(?:[.,]\d+)?)(?:\s*x\s*(\d+\/\d+|\d+(?:[.,]\d+)?)(?:\s+(\d\/\d))?)?/.exec(text);
  if (size) {
    const depth = studs(size[1]), width = studs(size[2]);
    if (/\b(beam|liftarm)\b/.test(text)) return box(Math.min(depth, width), 20, Math.max(depth, width), 0);
    if (/\bwheel\b/.test(text)) {
      // Rims have their diameter and width in millimeters.
      const [small, large] = [number(size[1]), number(size[2])].sort((a, b) => a - b).map(value => Math.min(200, Math.max(4, value)) * 2.5);
      return box(large, large, small, 0);
    }
    if (/\bsticker\b/.test(text)) return box(width, 1, depth);
    const flat = /\b(plate|tile|baseplate)\b/.test(text) && !/\bbrick\b/.test(text);
    const height = size[3] ? (number(size[3]) + (size[4] ? number(size[4]) : 0)) * 24 : flat ? 8 : 24;
    const result = box(width, Math.max(4, Math.min(LONGEST * 24, height)), depth);
    // The origin of a slope lies in the row that carries its studs.
    if (/\bslope\b/.test(text)) result.center[2] = 10 - depth / 2;
    return result;
  }
  const length = /\b(?:axle|beam|liftarm|bar|hose)\D*?(\d+(?:[.,]\d+)?)/.exec(text);
  if (/\bpin\b/.test(text)) return box(/\b(long|3l)\b/.test(text) ? 60 : 40, 16, 16, 0);
  if (length) return /\b(beam|liftarm)\b/.test(text) ? box(20, 20, studs(length[1]), 0) : box(studs(length[1]), 12, 12, 0);
  return UNKNOWN;
}

const surfaces = new Map<string, Surface[]>();

/** A plain box in place of a missing part, in the same form as compiled geometry. */
function missingPartSurfaces(instance: ImportedInstance): Surface[] {
  const { center, half } = missingPartBox(instance.part.name);
  const key = [...center, ...half].join();
  const known = surfaces.get(key);
  if (known) return known;
  const corner = (index: number) => [0, 1, 2].map(axis => center[axis] + (index & (1 << axis) ? half[axis] : -half[axis]));
  const positions: number[] = [], normals: number[] = [], edges: number[] = [];
  for (let axis = 0; axis < 3; axis++) {
    const u = 1 << ((axis + 1) % 3), v = 1 << ((axis + 2) % 3);
    for (const side of [0, 1 << axis]) {
      const quad = side ? [side, side | u, side | u | v, side | v] : [0, v, u | v, u];
      for (const index of [0, 1, 2, 0, 2, 3]) {
        positions.push(...corner(quad[index]));
        normals.push(...[0, 1, 2].map(value => value === axis ? (side ? 1 : -1) : 0));
      }
    }
    for (const start of [0, u, v, u | v]) edges.push(...corner(start), ...corner(start | (1 << axis)));
  }
  const result = [{
    colorCode: "16", positions: new Float32Array(positions), normals: new Float32Array(normals), edges: new Float32Array(edges),
  }];
  surfaces.set(key, result);
  return result;
}

/** Geometry to show in the editor: that of the part, or a box while it is missing. */
export function visibleSurfaces(model: ImportedModel, instance: ImportedInstance): Surface[] {
  return instance.part.status === "resolved" ? compilePart(model, instance.reference, "16") : missingPartSurfaces(instance);
}

export function visibleAlpha(instance: ImportedInstance, colorAlpha = 255): number {
  return instance.part.status === "resolved" ? colorAlpha : MISSING_PART_ALPHA;
}

/** The same part can be missing here and loaded there; both must not share buffers. */
export function visibleReference(instance: ImportedInstance): string {
  return `${instance.reference.toLowerCase()}${instance.part.status === "resolved" ? "" : "|missing"}`;
}
