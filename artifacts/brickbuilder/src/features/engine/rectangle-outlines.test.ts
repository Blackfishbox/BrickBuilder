// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { Box3, PerspectiveCamera, Vector3 } from "three";
import { RectangleOutlines } from "./rectangle-outlines";

describe("rectangle marker safety fallback", () => {
  it("clips camera-plane crossings and clears stale paths without a canvas or GPU", () => {
    const host = document.createElement("div"), rectangles = new RectangleOutlines(host);
    const camera = new PerspectiveCamera(60, 1, .1, 100);
    camera.position.set(0, 0, 6); camera.lookAt(0, 0, 0);
    rectangles.beginFrame(camera, 300, 300);
    rectangles.add(new Box3(new Vector3(-.01, -.01, 5.8), new Vector3(.01, .01, 6.1)), 300, 300, "#e87918");
    rectangles.finishFrame();
    const path = host.querySelector("path")!;
    expect(path.getAttribute("d")).toMatch(/^M/);
    expect(path.getAttribute("d")).not.toMatch(/NaN|Infinity/);
    expect(rectangles.element.style.pointerEvents).toBe("none");
    rectangles.beginFrame(camera, 300, 300); rectangles.finishFrame();
    expect(path.getAttribute("d")).toBe("");
    rectangles.dispose();
    expect(host.children).toHaveLength(0);
  });
  it("does not invent warnings for offscreen or behind-camera parts", () => {
    const host = document.createElement("div"), rectangles = new RectangleOutlines(host);
    const camera = new PerspectiveCamera(60, 1, .1, 100);
    camera.position.z = 6; camera.lookAt(0, 0, 0);
    rectangles.beginFrame(camera, 300, 300);
    for (const box of [
      new Box3(new Vector3(100, 100, 0), new Vector3(101, 101, 1)),
      new Box3(new Vector3(-1, -1, 10), new Vector3(1, 1, 11)),
    ]) rectangles.add(box, 300, 300, "#e87918");
    rectangles.finishFrame();
    expect(host.querySelectorAll("path")).toHaveLength(0);
    rectangles.dispose();
  });
});
