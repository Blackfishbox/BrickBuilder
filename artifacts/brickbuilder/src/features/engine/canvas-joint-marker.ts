import {
  BufferGeometry, Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, SphereGeometry, Vector3,
} from "three";
import type { CanvasLiveProps, CanvasRefs } from "./canvas-refs";

/** Draws the axis of the joint being edited on top of the parts; returns the cleanup. */
export function showJointMarker(refs: CanvasRefs, jointAxis: CanvasLiveProps["jointAxis"]) {
  const { sceneRef, jointMarkerRef, invalidatorRef } = refs;
  const scene = sceneRef.current;
  if (!scene || !jointAxis) return;
  const point = new Vector3(...jointAxis.point), half = new Vector3(...jointAxis.axis).setLength(3);
  const material = new LineBasicMaterial({ color: "#e0446b", depthTest: false, transparent: true });
  const geometry = new BufferGeometry().setFromPoints([point.clone().sub(half), point.clone().add(half)]);
  const dot = new SphereGeometry(0.18, 12, 8);
  const dotMaterial = new MeshBasicMaterial({ color: "#e0446b", depthTest: false, transparent: true });
  const line = new LineSegments(geometry, material), pivot = new Mesh(dot, dotMaterial);
  pivot.position.copy(point);
  line.renderOrder = pivot.renderOrder = 20;
  const marker = new Group();
  marker.name = "joint-axis";
  marker.add(line, pivot);
  scene.add(marker);
  jointMarkerRef.current = marker;
  invalidatorRef.current?.();
  return () => {
    scene.remove(marker);
    jointMarkerRef.current = null;
    geometry.dispose(); material.dispose(); dot.dispose(); dotMaterial.dispose();
    invalidatorRef.current?.();
  };
}
