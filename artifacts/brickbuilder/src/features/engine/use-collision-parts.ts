import { useMemo } from "react";
import type { BuilderCanvasProps } from "./builder-canvas-types";
import type { CollisionState } from "./use-canvas-collisions";
import { BRICK_DEFINITIONS } from "@/features/editor/model";
import type { Translate } from "@/i18n/I18nProvider";

interface CollisionPartsOptions extends Pick<BuilderCanvasProps, "bricks" | "imported"> {
  collisionState: Pick<CollisionState, "pairs" | "uncertainIds">;
  t: Translate;
}

/** Readable, numbered labels for colliding pairs and parts that could not be checked. */
export function useCollisionParts({ bricks, imported, collisionState, t }: CollisionPartsOptions) {
  const bricksById = useMemo(() => new Map(bricks.map(part => [part.id, part])), [bricks]);
  const instancesById = useMemo(
    () => new Map((imported?.instances ?? []).map(part => [part.id, part])),
    [imported],
  );
  const confirmedPairs = useMemo(() => {
    const basePartId = (id: string) => {
      const brick = bricksById.get(id);
      const instance = instancesById.get(id);
      const raw = brick ? BRICK_DEFINITIONS[brick.type].ldrawId : instance?.part.ldrawId ?? instance?.reference ?? id;
      return raw.replace(/^(?:parts[\\/])?/i, "").replace(/\.dat$/i, "");
    };
    const basePartLabel = (id: string) => {
      const brick = bricksById.get(id);
      const instance = instancesById.get(id);
      const partId = basePartId(id);
      const name = brick
        ? t(brick.type === "brick-2x4" ? "brick.classic" : brick.type === "brick-2x2" ? "brick.square" : "brick.narrow")
        : instance?.part.name?.trim();
      return name
        ? t("canvas.collisionPartNamedLabel", { name, id: partId })
        : t("canvas.collisionPartLabel", { id: partId });
    };
    const collidingPartIds = new Set<string>();
    for (const [a, b] of collisionState.pairs) { collidingPartIds.add(a); collidingPartIds.add(b); }
    const orderedCollidingIds: string[] = [];
    for (const brick of bricks) if (collidingPartIds.has(brick.id)) orderedCollidingIds.push(brick.id);
    for (const instance of imported?.instances ?? []) if (collidingPartIds.has(instance.id)) orderedCollidingIds.push(instance.id);
    const seenCollidingIds = new Set(orderedCollidingIds);
    for (const id of [...collidingPartIds].sort()) if (!seenCollidingIds.has(id)) orderedCollidingIds.push(id);
    const collidingLabelTotals = new Map<string, number>();
    for (const id of orderedCollidingIds) {
      const partId = basePartId(id);
      collidingLabelTotals.set(partId, (collidingLabelTotals.get(partId) ?? 0) + 1);
    }
    const collidingLabelIndex = new Map<string, number>();
    const collidingPartLabels = new Map<string, string>();
    for (const id of orderedCollidingIds) {
      const partId = basePartId(id);
      const label = basePartLabel(id);
      const number = (collidingLabelIndex.get(partId) ?? 0) + 1;
      collidingLabelIndex.set(partId, number);
      collidingPartLabels.set(id, (collidingLabelTotals.get(partId) ?? 0) > 1
        ? t("canvas.collisionPartOccurrence", { label, number })
        : label);
    }
    return collisionState.pairs.map(([a, b]) => ({
      key: JSON.stringify([a, b]),
      a,
      b,
      firstLabel: collidingPartLabels.get(a) ?? basePartLabel(a),
      secondLabel: collidingPartLabels.get(b) ?? basePartLabel(b),
    }));
  }, [bricks, imported, bricksById, instancesById, collisionState.pairs, t]);
  const uncertainParts = useMemo(() => {
    const uncertainPartNumbers = new Map<string, number>();
    return collisionState.uncertainIds.map(id => {
      const brick = bricksById.get(id);
      const instance = instancesById.get(id);
      const ldrawId = brick ? BRICK_DEFINITIONS[brick.type].ldrawId : instance?.part.ldrawId ?? instance?.reference ?? id;
      const number = (uncertainPartNumbers.get(ldrawId) ?? 0) + 1;
      uncertainPartNumbers.set(ldrawId, number);
      return { id, number, label: ldrawId.replace(/^(?:parts[\\/])?/i, "").replace(/\.dat$/i, "") };
    });
  }, [bricksById, instancesById, collisionState.uncertainIds]);
  return { confirmedPairs, uncertainParts };
}
