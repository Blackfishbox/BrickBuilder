import type { ToolMode } from "./model";

/** Direction of view, plus distance and target once they differ from showing the whole model. */
export interface SavedCamera {
  theta: number;
  phi: number;
  distance?: number;
  target?: [number, number, number];
}

interface ProjectView { camera?: SavedCamera; mode?: ToolMode }

const KEY = "brickbuilder-project-views";
/** The projects opened last; older ones start with the whole model again. */
const MAX_PROJECTS = 20;
const MODES: readonly unknown[] = ["view", "build", "select"];
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function readAll(): [string, ProjectView][] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((entry): entry is [string, ProjectView] =>
      Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "object" && entry[1] !== null) : [];
  } catch { return []; }
}

/** How a project was shown when it was last open on this device. */
export function readProjectView(projectId: string): ProjectView {
  const stored = readAll().find(([id]) => id === projectId)?.[1];
  if (!stored) return {};
  const { camera, mode } = stored, target: unknown = camera?.target;
  return {
    ...(MODES.includes(mode) && { mode }),
    ...(camera && finite(camera.theta) && finite(camera.phi) && { camera: {
      theta: camera.theta, phi: camera.phi,
      ...(finite(camera.distance) && camera.distance > 0 && Array.isArray(target) && target.length === 3 && target.every(finite) &&
        { distance: camera.distance, target: [target[0], target[1], target[2]] as [number, number, number] }),
    } }),
  };
}

export function saveProjectView(projectId: string, change: ProjectView): void {
  const all = readAll();
  const previous = all.find(([id]) => id === projectId)?.[1];
  const next = JSON.stringify([[projectId, { ...previous, ...change }], ...all.filter(([id]) => id !== projectId)].slice(0, MAX_PROJECTS));
  // Without storage the next start simply shows the whole model.
  try { window.localStorage.setItem(KEY, next); } catch { /* See above. */ }
}
