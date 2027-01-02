import type { MutableRefObject, RefObject } from "react";
import { Box3, Group, Mesh, PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from "three";
import type { BuilderCanvasProps, ActiveSelectionGesture, BrickHit } from "./builder-canvas-types";
import type { SelectionPoint } from "./selection-region";
import type { PointerPoint } from "./camera-gesture";
import type { SoftwareScene } from "./software-scene";
import { pickSoftwareInstance } from "./imported-selection";
import { instanceIndex } from "./instance-index";
import { createSelectionRegionTester } from "./selection-region";
import { brickConstructionBounds } from "./construction-floor";
import { stackingBounds } from "./stacking";

interface CanvasPickingOptions {
  host: HTMLElement;
  propsRef: MutableRefObject<BuilderCanvasProps>;
  cameraRef: MutableRefObject<PerspectiveCamera | null>;
  raycasterRef: MutableRefObject<Raycaster>;
  brickRootRef: MutableRefObject<Group | null>;
  importedRootRef: MutableRefObject<Group | null>;
  softwareSceneRef: MutableRefObject<SoftwareScene | undefined>;
  importedOffsetRef: MutableRefObject<number>;
  sceneModelRef: MutableRefObject<BuilderCanvasProps["imported"]>;
  sceneProjectRef: MutableRefObject<string | undefined>;
  selectionMarqueeSvgRef: RefObject<SVGSVGElement | null>;
  selectionMarqueePathRef: RefObject<SVGPathElement | null>;
}

/** How far next to a part a finger may land; about half the width of a fingertip. */
export const TOUCH_TAP_RADIUS = 16;
const TAP_RINGS = [5, 10, TOUCH_TAP_RADIUS];
const TAP_DIRECTIONS = 12;
const circle = (center: SelectionPoint, radius: number, count: number): SelectionPoint[] =>
  Array.from({ length: count }, (_, index) => {
    const angle = index / count * Math.PI * 2;
    return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
  });

export function createCanvasPickingController({
  host,
  propsRef,
  cameraRef,
  raycasterRef,
  brickRootRef,
  importedRootRef,
  softwareSceneRef,
  importedOffsetRef,
  sceneModelRef,
  sceneProjectRef,
  selectionMarqueeSvgRef,
  selectionMarqueePathRef,
}: CanvasPickingOptions) {
  const makeRay = (point: PointerPoint) => {
    const rect = host.getBoundingClientRect();
    const ndc = new Vector2(
      ((point.x - rect.left) / rect.width) * 2 - 1,
      -((point.y - rect.top) / rect.height) * 2 + 1,
    );
    const camera = cameraRef.current;
    if (!camera) return null;
    const raycaster = raycasterRef.current;
    raycaster.setFromCamera(ndc, camera);
    return raycaster;
  };

  const findBrick = (
    point: PointerPoint, requestedExcluded?: ReadonlySet<string>, only?: ReadonlySet<string>,
  ): BrickHit | null => {
    const hiddenParts = propsRef.current.hiddenIds;
    const excluded = hiddenParts?.size
      ? new Set([...(requestedExcluded ?? []), ...hiddenParts]) : requestedExcluded;
    const raycaster = makeRay(point);
    const root = brickRootRef.current;
    if (!raycaster || !root) return null;
    importedRootRef.current?.updateMatrixWorld(true);
    const brickMeshes = root.children.filter(
      (child): child is Mesh =>
        child instanceof Mesh &&
        (typeof child.userData.brickId === "string" ||
          Array.isArray(child.userData.brickIds)),
    );
    const intersections = raycaster.intersectObjects(brickMeshes, false).filter(hit => {
      const id = hit.object.userData.brickId ?? (hit.instanceId !== undefined
        ? hit.object.userData.brickIds?.[hit.instanceId] : undefined);
      return !excluded?.has(id) && (!only || only.has(id));
    });
    const hit = intersections[0];
    const sceneMatches = sceneModelRef.current === propsRef.current.imported &&
      sceneProjectRef.current === propsRef.current.projectId;
    const importedRoot = sceneMatches ? importedRootRef.current : null;
    const importedHit = importedRoot ? instanceIndex(importedRoot)?.pick(raycaster, excluded, only) : null;
    const software = sceneMatches ? softwareSceneRef.current : undefined;
    const softwareHit = software
      ? pickSoftwareInstance(raycaster.ray, software, importedOffsetRef.current, excluded, only)
      : null;
    const sourceHit = importedHit ?? softwareHit;
    if (sourceHit && (!hit || sourceHit.point.distanceTo(raycaster.ray.origin) < hit.distance)) return sourceHit;
    if (!hit) return null;
    let id = hit.object.userData.brickId as string | undefined;
    if (!id && hit.instanceId !== undefined) {
      const ids = hit.object.userData.brickIds as string[] | undefined;
      id = ids?.[hit.instanceId];
    }
    return id ? { id, point: hit.point.clone() } : null;
  };

  const boundsForSelectionId = (
    current: BuilderCanvasProps,
    id: string,
    bricksById: ReadonlyMap<string, BuilderCanvasProps["bricks"][number]>,
    importedById: ReadonlyMap<string, NonNullable<BuilderCanvasProps["imported"]>["instances"][number]>,
    modelBounds: ReadonlyMap<string, Box3> | undefined,
  ): Box3 | null => {
    if (current.hiddenIds?.has(id)) return null;
    const brick = bricksById.get(id);
    if (brick) return brickConstructionBounds(brick);
    const instance = importedById.get(id);
    if (!instance || !current.imported) return null;
    const sceneMatches = sceneModelRef.current === current.imported && sceneProjectRef.current === current.projectId;
    if (sceneMatches && importedRootRef.current) {
      const record = instanceIndex(importedRootRef.current)?.records.get(id);
      if (record && !record.bounds.isEmpty()) {
        return record.bounds.clone().applyMatrix4(importedRootRef.current.matrixWorld);
      }
    }
    if (sceneMatches) {
      const bounds = softwareSceneRef.current?.instanceBounds.get(id)?.clone();
      if (bounds) return bounds.translate(new Vector3(0, importedOffsetRef.current, 0));
    }
    const sourceBounds = modelBounds?.get(id)?.clone();
    return sourceBounds?.translate(new Vector3(0, importedOffsetRef.current, 0)) ?? null;
  };

  const rebaseSelectionGesture = (gesture: ActiveSelectionGesture, rectangle: DOMRect) => {
    const deltaX = gesture.viewportLeft - rectangle.left;
    const deltaY = gesture.viewportTop - rectangle.top;
    if (deltaX || deltaY) {
      gesture.start = { x: gesture.start.x + deltaX, y: gesture.start.y + deltaY };
      gesture.points = gesture.points.map(point => ({
        x: point.x + deltaX,
        y: point.y + deltaY,
      }));
      gesture.viewportLeft = rectangle.left;
      gesture.viewportTop = rectangle.top;
    }
  };

  const selectionIdsInRegion = (gesture: ActiveSelectionGesture): string[] => {
    const rectangle = host.getBoundingClientRect();
    rebaseSelectionGesture(gesture, rectangle);
    let polygon: SelectionPoint[];
    if (gesture.mode === "rectangle") {
      const end = gesture.points.at(-1) ?? gesture.start;
      polygon = [
        gesture.start,
        { x: end.x, y: gesture.start.y },
        end,
        { x: gesture.start.x, y: end.y },
      ];
    } else {
      polygon = gesture.points;
    }
    return partsInPolygon(gesture.camera, rectangle, polygon);
  };

  const partsInPolygon = (camera: PerspectiveCamera, rectangle: DOMRect, polygon: SelectionPoint[]): string[] => {
    if (rectangle.width <= 0 || rectangle.height <= 0) return [];
    importedRootRef.current?.updateMatrixWorld(true);
    const current = propsRef.current;
    const bricksById = new Map(current.bricks.map(part => [part.id, part]));
    const importedById = new Map((current.imported?.instances ?? []).map(part => [part.id, part]));
    const modelBounds = current.imported ? stackingBounds(current.imported) : undefined;
    const intersectsRegion = createSelectionRegionTester(camera, rectangle.width, rectangle.height, polygon);
    const ids = new Set<string>();
    for (const part of current.bricks) {
      const bounds = boundsForSelectionId(current, part.id, bricksById, importedById, modelBounds);
      if (bounds && intersectsRegion(bounds)) ids.add(part.id);
    }
    for (const instance of current.imported?.instances ?? []) {
      const bounds = boundsForSelectionId(current, instance.id, bricksById, importedById, modelBounds);
      if (bounds && intersectsRegion(bounds)) ids.add(instance.id);
    }
    return [...ids];
  };

  /** The part a tap means: the one under it, or with a finger the closest one within its width. */
  const findTappedBrick = (point: PointerPoint, touch: boolean): BrickHit | null => {
    const exact = findBrick(point);
    const camera = cameraRef.current;
    if (exact || !touch || !camera) return exact;
    const rectangle = host.getBoundingClientRect();
    camera.updateWorldMatrix(true, false);
    const center = { x: point.x - rectangle.left, y: point.y - rectangle.top };
    // Few parts are this close, and most taps next to the model end here.
    const near = new Set(partsInPolygon(camera, rectangle, circle(center, TOUCH_TAP_RADIUS, TAP_DIRECTIONS)));
    if (!near.size) return null;
    for (const radius of TAP_RINGS) {
      const hits = new Map<string, { hit: BrickHit; count: number }>();
      for (const sample of circle(point, radius, TAP_DIRECTIONS)) {
        const hit = findBrick(sample, undefined, near);
        if (!hit) continue;
        const known = hits.get(hit.id);
        if (known) known.count++;
        else hits.set(hit.id, { hit, count: 1 });
      }
      if (hits.size) return [...hits.values()].reduce((best, item) => item.count > best.count ? item : best).hit;
    }
    return null;
  };

  const hideSelectionMarquee = () => {
    if (selectionMarqueePathRef.current) selectionMarqueePathRef.current.style.display = "none";
  };

  const drawSelectionMarquee = (gesture: ActiveSelectionGesture, point: SelectionPoint) => {
    const path = selectionMarqueePathRef.current;
    if (!path) return;
    const rectangle = host.getBoundingClientRect();
    selectionMarqueeSvgRef.current?.setAttribute("viewBox", `0 0 ${rectangle.width} ${rectangle.height}`);
    let points: SelectionPoint[];
    if (gesture.mode === "rectangle") {
      points = [
        gesture.start,
        { x: point.x, y: gesture.start.y },
        point,
        { x: gesture.start.x, y: point.y },
      ];
    } else {
      points = gesture.points;
    }
    const [first, ...rest] = points;
    path.setAttribute("d", `M ${first.x} ${first.y} ${rest.map(item => `L ${item.x} ${item.y}`).join(" ")} Z`);
    path.style.display = "block";
  };

  const projectToPlane = (point: PointerPoint, y: number) => {
    const raycaster = makeRay(point);
    if (!raycaster) return null;
    const plane = new Plane(new Vector3(0, 1, 0), -y);
    const intersection = raycaster.ray.intersectPlane(plane, new Vector3());
    return intersection ? { x: intersection.x, y, z: intersection.z } : null;
  };

  return {
    makeRay,
    findBrick,
    findTappedBrick,
    selectionIdsInRegion,
    rebaseSelectionGesture,
    hideSelectionMarquee,
    drawSelectionMarquee,
    projectToPlane,
  };
}
