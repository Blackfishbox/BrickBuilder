import { Group, InstancedMesh, MeshLambertMaterial } from "three";
import { brickGeometry, disposeSceneObjects } from "./builder-canvas-renderer";
import type { CanvasLiveProps, CanvasRefs } from "./canvas-refs";
import { installInstructionFocus } from "./instruction-focus";
import { createLocalBrickEdgeBatches } from "./local-brick-edge-batches";
import { brickTransformMatrix } from "@/features/editor/brick-transform";
import type { Brick } from "@/features/editor/model";

interface BrickRootOptions extends Pick<CanvasLiveProps, "bricks" | "hiddenIds" | "projectId"> {
  refs: CanvasRefs;
  refreshInstructionFocus(): void;
}

/** Rebuilds the instanced draws of the three basic brick types. */
export function rebuildBrickRoot({ refs, bricks, hiddenIds, projectId, refreshInstructionFocus }: BrickRootOptions) {
  const {
    sceneRef, brickRootRef, sceneProjectRef, refreshConstructionAreaRef, rendererProfileRef, invalidatorRef,
  } = refs;
  const scene = sceneRef.current;
  const previousRoot = brickRootRef.current;
  if (!scene || !previousRoot) return;
  scene.remove(previousRoot);
  disposeSceneObjects(previousRoot);

  const nextRoot = new Group();
  nextRoot.visible = sceneProjectRef.current === projectId;
  const groups = new Map<string, Brick[]>();
  for (const brick of bricks) {
    if (hiddenIds?.has(brick.id)) continue;
    const key = `${brick.type}|${brick.color.toLowerCase()}`;
    const group = groups.get(key) ?? [];
    group.push(brick);
    groups.set(key, group);
  }

  for (const groupBricks of groups.values()) {
    const first = groupBricks[0];
    const material = new MeshLambertMaterial({ color: first.color });
    const instances = new InstancedMesh(
      // Focus is occurrence-specific; never attach its buffer to the shared cache.
      brickGeometry(first.type)!.clone(),
      material,
      groupBricks.length,
    );
    instances.castShadow = true;
    instances.receiveShadow = true;
    instances.userData.brickIds = groupBricks.map((brick) => brick.id);
    installInstructionFocus(instances);
    instances.name = `brick-group-${first.type}`;
    groupBricks.forEach((brick, index) => {
      instances.setMatrixAt(index, brickTransformMatrix(brick));
    });
    instances.instanceMatrix.needsUpdate = true;
    nextRoot.add(instances);
  }

  const profile = rendererProfileRef.current;
  if (profile === "standard" || profile === "legacy") {
    for (const edgeBatch of createLocalBrickEdgeBatches(bricks.filter(brick => !hiddenIds?.has(brick.id)), profile === "legacy")) nextRoot.add(edgeBatch);
  }

  scene.add(nextRoot);
  brickRootRef.current = nextRoot;
  refreshConstructionAreaRef.current?.();
  refreshInstructionFocus();
  invalidatorRef.current?.();
}
