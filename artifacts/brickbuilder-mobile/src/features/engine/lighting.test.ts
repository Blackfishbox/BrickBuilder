import { Color, DirectionalLight, HemisphereLight } from "three";
import { expect, it } from "vitest";
import {
  BUILDER_LIGHTING, createBuilderLighting, INSTRUCTION_LIGHTING, softwareLightIntensity,
  STUDIO_DARK_PART_LIFT, studioDarkPartGain, THUMBNAIL_LIGHTING,
} from "./lighting";

it("uses stronger neutral fill in the builder without losing directional light", () => {
  const lights = createBuilderLighting();
  const fill = lights.children.find(child => child instanceof HemisphereLight) as HemisphereLight;
  const sun = lights.children.find(child => child instanceof DirectionalLight) as DirectionalLight;
  expect(fill.intensity).toBeCloseTo(Math.PI * BUILDER_LIGHTING.hemisphere);
  expect(fill.intensity).toBeGreaterThan(Math.PI * 0.65);
  expect(fill.color.getHex()).toBe(0xffffff);
  expect(fill.groundColor.r).toBe(fill.groundColor.g);
  expect(fill.groundColor.g).toBe(fill.groundColor.b);
  expect(sun.intensity).toBeGreaterThan(0);
  expect(sun.position.toArray()).toEqual([...BUILDER_LIGHTING.direction]);
});

it("brightens PDF and thumbnail fill without removing their directional shading", () => {
  expect(INSTRUCTION_LIGHTING.ambient).toBeGreaterThan(2.1);
  expect(INSTRUCTION_LIGHTING.sun).toBe(2.7);
  expect(THUMBNAIL_LIGHTING.ambient).toBeGreaterThan(0.5);
  expect(THUMBNAIL_LIGHTING.sun).toBeGreaterThan(0);
});

it("brightens software-rendered shadows without bleaching source colors", () => {
  for (const dot of [-1, -0.8, -0.5, 0, 0.5, 0.8, 1]) {
    const intensity = softwareLightIntensity(dot);
    expect(intensity).toBeGreaterThanOrEqual(0.58 + 0.42 * Math.abs(dot) - 1e-12);
    expect(intensity).toBeLessThanOrEqual(1);
    expect(intensity).toBe(softwareLightIntensity(-dot));
  }
  expect(softwareLightIntensity(0)).toBe(0.74);
  expect(softwareLightIntensity(1)).toBe(1);
});

it("lifts only near-black Studio surfaces while retaining their hue and all brighter colors", () => {
  const black = new Color("#1B2A34");
  const gain = studioDarkPartGain(black.r, black.g, black.b);
  expect(gain).toBe(STUDIO_DARK_PART_LIFT.gain);
  const lifted = black.clone().multiplyScalar(gain);
  expect(lifted.r / black.r).toBeCloseTo(lifted.g / black.g, 8);
  expect(lifted.g / black.g).toBeCloseTo(lifted.b / black.b, 8);
  expect(studioDarkPartGain(0, 0, 0)).toBe(1);
  expect(studioDarkPartGain(1, 1, 1)).toBe(1);
  const red = new Color("#ff0000");
  expect(studioDarkPartGain(red.r, red.g, red.b)).toBe(1);
  const darkGreen = new Color("#00451A");
  expect(studioDarkPartGain(darkGreen.r, darkGreen.g, darkGreen.b)).toBe(STUDIO_DARK_PART_LIFT.gain);
  const liftedGreen = darkGreen.clone().multiplyScalar(STUDIO_DARK_PART_LIFT.gain);
  expect(liftedGreen.g / darkGreen.g).toBeCloseTo(liftedGreen.b / darkGreen.b, 8);
  expect(liftedGreen.getHex()).not.toBe(0xffffff);
  expect(lifted.getHex()).not.toBe(black.getHex());
  expect(lifted.getHex()).not.toBe(0xffffff);
});
