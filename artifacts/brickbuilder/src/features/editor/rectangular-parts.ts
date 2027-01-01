/** Plain rectangular parts, the only ones that can be combined or divided without changing the shape. */

/** Height of a plate or tile in LDU; a brick is three plates high. */
export const LAYER = 8;
/** Width of one stud in LDU. */
export const STUD = 20;

export type PartFamily = "studded" | "tile";
export interface RectangularPart {
  family: PartFamily;
  ldrawId: string;
  /** English catalog name, like everywhere else in the parts list. */
  name: string;
  /** Footprint in studs with `width <= length`; the length runs along the x axis of the part. */
  width: number;
  length: number;
  /** Height in plates. */
  layers: number;
}

const PLATES = `1x1:3024 1x2:3023b 1x3:3623 1x4:3710 1x5:78329 1x6:3666 1x8:3460 1x10:4477 1x12:60479
  2x2:3022 2x3:3021 2x4:3020 2x6:3795 2x8:3034 2x10:3832 2x12:2445 2x14:91988 2x16:4282 3x3:11212
  4x4:3031 4x6:3032 4x8:3035 4x10:3030 4x12:3029 6x6:3958 6x8:3036 6x10:3033 6x12:3028 6x14:3456
  6x16:3027 6x24:3026 8x8:41539 8x16:92438 16x16:91405`;
const BRICKS = `1x1:3005 1x2:3004 1x3:3622 1x4:3010 1x6:3009 1x8:3008 1x10:6111 1x12:6112 1x16:2465
  2x2:3003 2x3:3002 2x4:3001 2x6:2456 2x8:3007 2x10:3006 4x6:2356 4x10:6212 4x12:4202 8x8:4201 8x16:4204`;
// Brick heights. Of parts with several moulds, the current one is used.
const TALL_BRICKS = `1x1x3:14716 1x1x5:2453b 1x2x2:3245c 1x2x3:22886 1x2x5:2454b 1x4x3:49311 1x6x5:3754
  2x2x3:30145 2x4x3:30144 2x6x3:6213`;
const TILES = `1x1:3070b 1x2:3069b 1x3:63864 1x4:2431 1x6:6636 1x8:4162 2x2:3068b 2x3:26603 2x4:87079
  2x6:69729 4x4:1751 6x6:10202`;
/** Other moulds with the same outer shape. Visible differences, such as a missing tile groove, are left out. */
const ALIASES: Readonly<Record<string, string>> = {
  "3023": "3023b", "3023a": "3023b", "28653": "3023b", "94148": "3022", "42534": "41539",
  "30071": "3005", "3065": "3004", "45505": "3622", "44237": "2456", "93888": "3007", "92538": "3006",
  "44042": "2356", "60033": "4202", "43802": "4201", "44041": "4204",
  "3245": "3245c", "3245a": "3245c", "3245b": "3245c", "2453": "2453b", "2453a": "2453b",
  "2454": "2454b", "2454a": "2454b", "2431b": "2431",
};

const parse = (kind: "Plate" | "Brick" | "Tile", table: string): RectangularPart[] => table.trim().split(/\s+/).map(entry => {
  const [size, ldrawId] = entry.split(":"), [width, length, height = 1] = size.split("x").map(Number);
  return {
    family: kind === "Tile" ? "tile" : "studded", ldrawId, width, length,
    layers: kind === "Brick" ? height * 3 : 1,
    name: `${kind} ${size.replaceAll("x", " x ")}`,
  };
});

export const RECTANGULAR_PARTS: readonly RectangularPart[] = [
  ...parse("Plate", PLATES), ...parse("Brick", BRICKS), ...parse("Brick", TALL_BRICKS), ...parse("Tile", TILES),
];

const sizeKey = (family: PartFamily, a: number, b: number, layers: number) =>
  `${family}:${Math.min(a, b)}x${Math.max(a, b)}x${layers}`;
const bySize = new Map(RECTANGULAR_PARTS.map(part => [sizeKey(part.family, part.width, part.length, part.layers), part]));
const byId = new Map(RECTANGULAR_PARTS.map(part => [part.ldrawId, part]));

/** The part with exactly this footprint (in any direction) and height. */
export const rectangularPart = (family: PartFamily, a: number, b: number, layers: number) =>
  bySize.get(sizeKey(family, a, b, layers));

/** Exact part numbers only: a printed or modified variant must never be replaced by the plain part. */
export function rectangularPartById(ldrawId: string): RectangularPart | undefined {
  const id = ldrawId.toLowerCase().replace(/\.dat$/, "");
  return byId.get(Object.hasOwn(ALIASES, id) ? ALIASES[id] : id);
}
