// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { readProjectView, saveProjectView } from "./project-view";

beforeEach(() => localStorage.clear());

it("keeps camera and mode of each project apart and for a limited number of projects", () => {
  saveProjectView("a", { mode: "select" });
  saveProjectView("a", { camera: { theta: 1, phi: 0.5, distance: 30, target: [1, 2, 3] } });
  saveProjectView("b", { camera: { theta: 2, phi: 0.7 } });
  expect(readProjectView("a")).toEqual({ mode: "select", camera: { theta: 1, phi: 0.5, distance: 30, target: [1, 2, 3] } });
  expect(readProjectView("b")).toEqual({ camera: { theta: 2, phi: 0.7 } });
  for (let index = 0; index < 20; index++) saveProjectView(`later-${index}`, { mode: "view" });
  expect(readProjectView("a")).toEqual({});
  expect(readProjectView("later-0")).toEqual({ mode: "view" });
});

it("ignores damaged entries and a storage that cannot be written", () => {
  localStorage.setItem("brickbuilder-project-views", "{");
  expect(readProjectView("a")).toEqual({});
  localStorage.setItem("brickbuilder-project-views", JSON.stringify([null, ["a", {
    mode: "delete", camera: { theta: 1, phi: 2, distance: -4, target: [1, null, 3] },
  }], ["b", { camera: { theta: "1", phi: 2 } }]]));
  expect(readProjectView("a")).toEqual({ camera: { theta: 1, phi: 2 } });
  expect(readProjectView("b")).toEqual({});
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  expect(() => saveProjectView("a", { mode: "view" })).not.toThrow();
  vi.restoreAllMocks();
});
