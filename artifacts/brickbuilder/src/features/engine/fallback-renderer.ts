import { Box3, Color, PerspectiveCamera, Vector3 } from "three";
import type { Brick } from "../editor/model";
import { brickTransformMatrix } from "../editor/brick-transform";
import { resolveColor } from "../formats/colors";
import { instructionDisplayColor } from "./instruction-focus";
import { localBrickEdges, localBrickEdgeNormals, localBrickTriangles } from "./local-brick-geometry";
import { SOFTWARE_LIGHTING, softwareLightIntensity } from "./lighting";
import { worldMatrix } from "./ldraw-geometry";
import { INTERACTIVE_TRIANGLE_BUDGET, type SoftwareScene } from "./software-scene";
import { constructionArea, type ConstructionArea } from "./construction-floor";
import {
  deriveLineNormals, NORMAL_EDGE_CONTRAST, NORMAL_EDGE_WIDTH_PX,
} from "./wide-lines";
import { fillPolygon, polygonPath, type ProjectedPoint } from "./builder-canvas-utils";
import type { PlacementPreviewGeometry } from "./builder-canvas-types";

export class FallbackRenderer {
  readonly domElement = document.createElement("canvas");
  private readonly context = this.domElement.getContext("2d");
  private pixelRatio = Math.min(window.devicePixelRatio || 1, 1.25);
  private width = 1;
  private height = 1;

  constructor() {
    if (!this.context) throw new Error("2D canvas fallback is unavailable.");
  }

  setSize(width: number, height: number): void {
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 1.25);
    this.width = width;
    this.height = height;
    this.domElement.width = Math.max(1, Math.round(width * this.pixelRatio));
    this.domElement.height = Math.max(1, Math.round(height * this.pixelRatio));
    this.domElement.style.width = `${width}px`;
    this.domElement.style.height = `${height}px`;
  }

  render(
    camera: PerspectiveCamera,
    target: Vector3,
    bricks: Brick[],
    selectedId: string | null,
    imported?: SoftwareScene,
    importOffset = 0,
    interactive = false,
    instructionFocusIds?: ReadonlySet<string>,
    floor: ConstructionArea = constructionArea(new Box3()),
    darkMode = false,
    placementGeometry?: PlacementPreviewGeometry | null,
    placementBrick?: Brick | null,
    edgeMode = "off",
    selectedIds?: readonly string[],
    instructionFadePreviousParts = true,
    hiddenIds?: ReadonlySet<string>,
    hideConstructionGround = false,
    automaticStepIds?: readonly string[],
  ): void {
    const context = this.context;
    if (!context) return;
    camera.updateMatrixWorld(true);
    const forward = target.clone().sub(camera.position).normalize();
    const right = new Vector3().crossVectors(forward, camera.up).normalize();
    const up = new Vector3().crossVectors(right, forward).normalize();
    const focalLength = (this.height / 2) / Math.tan((camera.fov * Math.PI) / 360);
    context.setTransform(this.pixelRatio, 0, 0, this.pixelRatio, 0, 0);
    context.clearRect(0, 0, this.width, this.height);
    context.fillStyle = darkMode ? "#111a18" : "#eef1ec";
    context.fillRect(0, 0, this.width, this.height);

    const project = (x: number, y: number, z: number): ProjectedPoint => {
      const relative = new Vector3(x, y, z).sub(camera.position);
      const depth = relative.dot(forward);
      return {
        x: this.width / 2 + (relative.dot(right) * focalLength) / depth,
        y: this.height / 2 - (relative.dot(up) * focalLength) / depth,
        depth,
      };
    };

    if (!hideConstructionGround) {
      const board = [
        project(floor.minX, -0.025, floor.minZ),
        project(floor.maxX, -0.025, floor.minZ),
        project(floor.maxX, -0.025, floor.maxZ),
        project(floor.minX, -0.025, floor.maxZ),
      ];
      fillPolygon(context, board, darkMode ? "#1d2b26" : "#e1e6df", darkMode ? "#31483f" : "#d2d9d1");
      context.save();
      polygonPath(context, board);
      context.clip();
      context.lineWidth = 0.7;
      context.strokeStyle = darkMode ? "rgba(144, 177, 157, 0.38)" : "rgba(118, 139, 126, 0.35)";
      const firstX = Math.ceil(floor.minX / floor.gridStride) * floor.gridStride;
      const lastX = Math.floor(floor.maxX / floor.gridStride) * floor.gridStride;
      const firstZ = Math.ceil(floor.minZ / floor.gridStride) * floor.gridStride;
      const lastZ = Math.floor(floor.maxZ / floor.gridStride) * floor.gridStride;
      const coordinates: { axis: "x" | "z"; value: number }[] = [];
      for (let coordinate = firstX; coordinate <= lastX; coordinate += floor.gridStride) coordinates.push({ axis: "x", value: coordinate });
      for (let coordinate = firstZ; coordinate <= lastZ; coordinate += floor.gridStride) coordinates.push({ axis: "z", value: coordinate });
      for (const { axis, value: coordinate } of coordinates) {
        const isMajorLine = Math.abs(coordinate % 5) < 0.001;
        context.lineWidth = isMajorLine ? 0.7 : 0.45;
        context.strokeStyle = darkMode
          ? isMajorLine ? "rgba(144, 177, 157, 0.42)" : "rgba(144, 177, 157, 0.22)"
          : isMajorLine ? "rgba(118, 139, 126, 0.35)" : "rgba(118, 139, 126, 0.17)";
        const line = axis === "x"
          ? [project(coordinate, -0.018, floor.minZ), project(coordinate, -0.018, floor.maxZ)]
          : [project(floor.minX, -0.018, coordinate), project(floor.maxX, -0.018, coordinate)];
        context.beginPath();
        context.moveTo(line[0].x, line[0].y);
        context.lineTo(line[1].x, line[1].y);
        context.stroke();
      }
      context.restore();
    }

    const revealIds = automaticStepIds && new Set(automaticStepIds);
    const revealFaces: { points: ProjectedPoint[]; depth: number; color: string; alpha: number }[] = [];
    const importedFaces: { points: ProjectedPoint[]; depth: number; color: string; alpha: number; opacity: number }[] = [];
    if (imported) {
      const stride = interactive ? Math.max(1, Math.ceil(imported.triangleCount / INTERACTIVE_TRIANGLE_BUDGET)) : 1;
      for (let triangle = 0; triangle < imported.triangleCount; triangle += stride) {
        if (imported.alpha[triangle] === 0) continue;
        if (hiddenIds?.size && hiddenIds.has(imported.triangleIds[triangle])) continue;
        const index = triangle * 9, vertices = imported.positions;
        const points = [0, 3, 6].map(offset =>
          project(vertices[index + offset], vertices[index + offset + 1] + importOffset, vertices[index + offset + 2]));
        if (points.some(point => point.depth < 0.1)) continue;
        const area = (points[1].x - points[0].x) * (points[2].y - points[0].y) -
          (points[1].y - points[0].y) * (points[2].x - points[0].x);
        if (Math.abs(area) < 0.08) continue;
        const color = imported.instructionColors?.[triangle] ?? imported.colors[triangle];
        const face = {
          points,
          depth: points.reduce((sum, point) => sum + point.depth, 0) / 3,
          color,
          alpha: imported.alpha[triangle],
          opacity: 1,
        };
        importedFaces.push(face);
        if (revealIds?.has(imported.triangleIds[triangle])) revealFaces.push(face);
      }
    }
    if (placementGeometry) {
      const transform = worldMatrix(placementGeometry.matrix);
      const a = new Vector3(), b = new Vector3(), c = new Vector3(), normal = new Vector3();
      const light = new Vector3(0.4, 0.8, 0.5).normalize();
      for (const surface of placementGeometry.surfaces) {
        const mapping = resolveColor(surface.colorCode === "16" ? placementGeometry.colorCode : surface.colorCode);
        const base = new Color(mapping?.hex ?? "#ff00ff");
        const alpha = (mapping?.alpha ?? 255) / 255;
        for (let index = 0; index < surface.positions.length; index += 9) {
          a.fromArray(surface.positions, index).applyMatrix4(transform);
          b.fromArray(surface.positions, index + 3).applyMatrix4(transform);
          c.fromArray(surface.positions, index + 6).applyMatrix4(transform);
          const points = [project(a.x, a.y, a.z), project(b.x, b.y, b.z), project(c.x, c.y, c.z)];
          if (points.some(point => point.depth < 0.1)) continue;
          const area = (points[1].x - points[0].x) * (points[2].y - points[0].y) -
            (points[1].y - points[0].y) * (points[2].x - points[0].x);
          if (Math.abs(area) < 0.08) continue;
          normal.copy(b).sub(a).cross(c.clone().sub(a)).normalize();
          importedFaces.push({
            points,
            depth: points.reduce((sum, point) => sum + point.depth, 0) / 3,
            color: base.clone().multiplyScalar(softwareLightIntensity(normal.dot(light))).getStyle(),
            alpha,
            opacity: 1,
          });
        }
      }
    }
    if (importedFaces.length) {
      importedFaces.sort((a, b) => b.depth - a.depth);
      for (const face of importedFaces) {
        polygonPath(context, face.points);
        context.globalAlpha = face.alpha * face.opacity;
        context.fillStyle = face.color;
        context.fill();
      }
      context.globalAlpha = 1;
    }

    let remainingEdgeSegments = 12_000;
    const drawSegments = (
      positions: Float32Array,
      transform: import("three").Matrix4,
      yOffset: number,
      normals: Float32Array,
      colorForSegment: (segment: number) => string,
      light: Vector3,
      ambient: number,
      direct: number,
      focused?: boolean,
    ) => {
      const a = new Vector3(), b = new Vector3(), normal = new Vector3();
      const strokes = new Map<string, ProjectedPoint[][]>();
      for (let index = 0; index + 5 < positions.length && remainingEdgeSegments > 0; index += 6) {
        remainingEdgeSegments--;
        a.fromArray(positions, index).applyMatrix4(transform);
        b.fromArray(positions, index + 3).applyMatrix4(transform);
        const first = project(a.x, a.y + yOffset, a.z);
        const second = project(b.x, b.y + yOffset, b.z);
        if (first.depth < 0.1 || second.depth < 0.1) continue;
        normal.fromArray(normals, index).transformDirection(transform);
        const base = new Color(colorForSegment(index / 6));
        if (focused !== undefined) instructionDisplayColor(base, focused);
        const color = edgeMode === "thin-white"
          ? "#ffffff"
          : base.multiplyScalar((ambient + direct * Math.abs(normal.dot(light))) * NORMAL_EDGE_CONTRAST).getStyle();
        const segments = strokes.get(color) ?? [];
        segments.push([first, second]);
        strokes.set(color, segments);
      }
      for (const [color, segments] of strokes) {
        context.beginPath();
        for (const [first, second] of segments) {
          context.moveTo(first.x, first.y);
          context.lineTo(second.x, second.y);
        }
        context.strokeStyle = color;
        context.stroke();
      }
    };
    context.lineWidth = NORMAL_EDGE_WIDTH_PX;
    if (edgeMode !== "off" && imported) {
      const light = new Vector3(-0.4, 0.8, 0.5).normalize();
      for (const record of imported.edgeRecords) {
        if (remainingEdgeSegments <= 0) break;
        if (hiddenIds?.has(record.instance.id)) continue;
        if (record.localEdges.length) {
          drawSegments(
            record.localEdges,
            worldMatrix(record.currentMatrix),
            importOffset,
            record.localEdgeNormals,
            segment => resolveColor(record.localEdgeColorCodes[segment] === "16"
              ? record.instance.colorCode : record.localEdgeColorCodes[segment])?.hex ?? "#ff00ff",
            light,
            SOFTWARE_LIGHTING.ambient,
            SOFTWARE_LIGHTING.direct,
            instructionFocusIds === undefined ? undefined :
              instructionFadePreviousParts ? instructionFocusIds.has(record.instance.id) : true,
          );
        }
      }
    }
    if (edgeMode !== "off" && placementGeometry) {
      const transform = worldMatrix(placementGeometry.matrix);
      const light = new Vector3(0.4, 0.8, 0.5).normalize();
      for (const surface of placementGeometry.surfaces) {
        if (remainingEdgeSegments <= 0) break;
        const colorCode = surface.colorCode === "16" ? placementGeometry.colorCode : surface.colorCode;
        drawSegments(
          surface.edges,
          transform,
          0,
          deriveLineNormals(surface.edges, surface.positions, surface.normals),
          () => resolveColor(colorCode)?.hex ?? "#ff00ff",
          light,
          SOFTWARE_LIGHTING.ambient,
          SOFTWARE_LIGHTING.direct,
        );
      }
    }

    const orderedBricks = [...bricks, ...(placementBrick ? [placementBrick] : [])].sort((first, second) =>
      camera.position.distanceTo(new Vector3(second.x, second.y, second.z)) -
      camera.position.distanceTo(new Vector3(first.x, first.y, first.z)));
    const selectedBrickIds = new Set(selectedIds ?? []);
    if (selectedId) selectedBrickIds.add(selectedId);
    let visibleUnselectedBricks = 0;
    const brickDrawLimit = interactive ? 300 : 1200;
    for (const brick of orderedBricks) {
      if (hiddenIds?.has(brick.id)) continue;
      const center = project(brick.x, brick.y, brick.z);
      if (center.depth < 0.1 || center.x < -96 || center.x > this.width + 96 ||
          center.y < -96 || center.y > this.height + 96) continue;
      const isSelected = selectedBrickIds.has(brick.id);
      if (!isSelected && visibleUnselectedBricks >= brickDrawLimit && !revealIds?.has(brick.id)) continue;
      if (!isSelected) visibleUnselectedBricks++;
      const transform = brickTransformMatrix(brick);
      const color = new Color(brick.color);
      if (instructionFocusIds !== undefined && instructionFadePreviousParts && !instructionFocusIds.has(brick.id)) {
        instructionDisplayColor(color, false);
      }
      const triangles = localBrickTriangles(brick.type);
      const faces: { points: ProjectedPoint[]; depth: number; shade: number; opacity: number }[] = [];
      const light = new Vector3(0.4, 0.8, 0.5).normalize();
      for (let index = 0; index < triangles.length; index += 9) {
        const world = [0, 3, 6].map(offset =>
          new Vector3().fromArray(triangles, index + offset).applyMatrix4(transform));
        const normal = world[1].clone().sub(world[0]).cross(world[2].clone().sub(world[0])).normalize();
        if (normal.dot(camera.position.clone().sub(world[0])) <= 0) continue;
        const points = world.map(point => project(point.x, point.y, point.z));
        if (points.some(point => point.depth < 0.1)) continue;
        faces.push({
          points,
          depth: points.reduce((sum, point) => sum + point.depth, 0) / 3,
          shade: softwareLightIntensity(normal.dot(light)),
          opacity: 1,
        });
      }
      faces.sort((first, second) => second.depth - first.depth);
      for (const face of faces) {
        polygonPath(context, face.points);
        context.fillStyle = color.clone().multiplyScalar(face.shade).getStyle();
        if (revealIds?.has(brick.id)) revealFaces.push({ ...face, color: context.fillStyle, alpha: face.opacity });
        context.globalAlpha = face.opacity;
        context.fill();
      }
      context.globalAlpha = 1;
      if (edgeMode !== "off" && remainingEdgeSegments > 0) {
        drawSegments(
          localBrickEdges(brick.type),
          transform,
          0,
          localBrickEdgeNormals(brick.type),
          () => color.getStyle(),
          new Vector3(0.4, 0.8, 0.5).normalize(),
          SOFTWARE_LIGHTING.ambient,
          SOFTWARE_LIGHTING.direct,
        );
      }
    }
    // As in WebGL, reveal the current step through older plastic without
    // removing that plastic. Alternate physical scanlines in the software view.
    if (revealFaces.length) {
      context.save();
      context.beginPath();
      for (let y = 0; y < this.domElement.height; y += 2) {
        context.rect(0, y / this.pixelRatio, this.width, 1 / this.pixelRatio);
      }
      context.clip();
      for (const face of revealFaces.sort((a, b) => b.depth - a.depth)) {
        polygonPath(context, face.points);
        context.globalAlpha = face.alpha;
        context.fillStyle = face.color;
        context.fill();
      }
      context.restore();
    }
  }
}
