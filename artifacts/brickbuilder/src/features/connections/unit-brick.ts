import { candidates } from "@workspace/ldraw-source";
import type { ImportedModel } from "../formats/types";
import type { Connector } from "./types";

/** "Brick 1 x 1 …", including round, modified and tall ones; no plates or tiles. */
const UNIT_BRICK = /^[~=_]?brick,?\s+(?:(?:round|modified),?\s+)?1\s*x\s*1(?![\d.])/i;

/** Whether the placed part is a 1×1 brick, judged by its name or LDraw header. */
export function isUnitBrick(model: ImportedModel, id: string): boolean {
  const instance = model.instances.find(value => value.id === id);
  if (!instance) return false;
  if (UNIT_BRICK.test(instance.part.name?.trim() ?? "")) return true;
  try {
    const path = candidates(instance.reference).find(value => Object.hasOwn(model.resources, value));
    const title = path && /^\uFEFF?0\s+(.+)/.exec(model.resources[path].content)?.[1];
    return UNIT_BRICK.test(title?.trim() ?? "");
  } catch { return false; }
}

/** An ordinary stud sitting in the socket of another part. */
export function isStud(a: Connector, b: Connector): boolean {
  const male = a.gender === "M" ? a : b;
  return a.gender !== b.gender && a.family === "cylinder" && b.family === "cylinder" &&
    male.length === 4 && male.sections[0]?.radius === 6;
}
