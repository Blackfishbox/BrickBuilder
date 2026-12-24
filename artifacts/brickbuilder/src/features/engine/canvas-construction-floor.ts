import type { MutableRefObject } from "react";
import { Box3, BoxGeometry, LineBasicMaterial, LineSegments, Mesh, MeshLambertMaterial, Scene, Vector3 } from "three";
import type { BuilderCanvasProps } from "./builder-canvas-types";
import type { ImportedModel } from "../formats/types";
import type { SoftwareScene } from "./software-scene";
import type { ConstructionArea } from "./construction-floor";
import { brickConstructionBounds, constructionArea, createStudGridGeometry } from "./construction-floor";
import { instanceIndex } from "./instance-index";

interface ConstructionFloorOptions {
  scene: Scene;
  darkMode: boolean;
  propsRef: MutableRefObject<BuilderCanvasProps>;
  constructionBoundsRef: MutableRefObject<Box3>;
  constructionAreaRef: MutableRefObject<ConstructionArea>;
  importedRootRef: MutableRefObject<import("three").Group | null>;
  softwareSceneRef: MutableRefObject<SoftwareScene | undefined>;
  importedOffsetRef: MutableRefObject<number>;
  sceneModelRef: MutableRefObject<ImportedModel | undefined>;
  sceneProjectRef: MutableRefObject<string | undefined>;
  invalidate(): void;
}

export function createCanvasConstructionFloor({
  scene,
  darkMode,
  propsRef,
  constructionBoundsRef,
  constructionAreaRef,
  importedRootRef,
  softwareSceneRef,
  importedOffsetRef,
  sceneModelRef,
  sceneProjectRef,
  invalidate,
}: ConstructionFloorOptions) {
  const boardMaterial = new MeshLambertMaterial({ color: darkMode ? "#1d2b26" : "#e1e6df" });
  const board = new Mesh(new BoxGeometry(34, 0.14, 34), boardMaterial);
  board.name = "construction-floor";
  board.position.y = -0.1;
  board.receiveShadow = true;
  scene.add(board);
  const gridMaterial = new LineBasicMaterial({
    color: darkMode ? "#91ad9b" : "#96a99d",
    transparent: true,
    opacity: darkMode ? 0.72 : 0.62,
  });
  const grid = new LineSegments(createStudGridGeometry(constructionArea(new Box3())), gridMaterial);
  grid.name = "construction-grid";
  grid.position.set(0, -0.025, 0);
  scene.add(grid);
  let floorSignature = "";

  const refreshConstructionArea = (candidate?: Box3) => {
    const bounds = candidate
      ? constructionBoundsRef.current.clone().union(candidate)
      : new Box3();
    if (!candidate) {
      for (const brick of propsRef.current.bricks) bounds.union(brickConstructionBounds(brick));
      const model = propsRef.current.imported;
      if (model && sceneProjectRef.current === propsRef.current.projectId && sceneModelRef.current === model) {
        const root = importedRootRef.current;
        if (root) {
          root.updateMatrixWorld(true);
          const index = instanceIndex(root);
          for (const entry of index?.records.values() ?? []) {
            if (!entry.bounds.isEmpty()) bounds.union(entry.bounds.clone().applyMatrix4(root.matrixWorld));
          }
        } else if (softwareSceneRef.current) {
          const offset = new Vector3(0, importedOffsetRef.current, 0);
          for (const instanceBounds of softwareSceneRef.current.instanceBounds.values()) {
            bounds.union(instanceBounds.clone().translate(offset));
          }
        }
      }
      constructionBoundsRef.current.copy(bounds);
    } else {
      constructionBoundsRef.current.union(candidate);
    }
    const area = constructionArea(bounds);
    const signature = [area.minX, area.maxX, area.minZ, area.maxZ, area.gridStride].join(":");
    if (signature === floorSignature) return;
    floorSignature = signature;
    constructionAreaRef.current = area;
    const previousBoardGeometry = board.geometry;
    board.geometry = new BoxGeometry(area.width, 0.14, area.depth);
    board.position.set(area.centerX, -0.1, area.centerZ);
    previousBoardGeometry.dispose();
    const previousGridGeometry = grid.geometry;
    grid.geometry = createStudGridGeometry(area);
    grid.position.set(area.centerX, -0.025, area.centerZ);
    previousGridGeometry.dispose();
    invalidate();
  };

  return { refreshConstructionArea };
}
