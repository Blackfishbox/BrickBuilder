import { expect, it, vi } from "vitest";
import type { BuilderDocument } from "../editor/model";
const { image, dispose } = vi.hoisted(() => ({
  image: vi.fn(() => "data:image/png;base64,preview"),
  dispose: vi.fn(),
}));
vi.mock("./software-render", () => ({
  createSoftwareInstructionRenderer: vi.fn(async () => ({ image, dispose })),
}));
import { instructionCalloutImage } from "./callouts";

it("keeps instruction previews opaque and separately caches transparent editor previews", async () => {
  const document = {
    id: "synthetic", bricks: [], imported: { instances: [{ id: "p1", sourceOccurrence: [0] }] },
  } as unknown as BuilderDocument;
  const callout = { id: "group", title: "Assembly", occurrence: [0] };
  const signal = new AbortController().signal;
  await instructionCalloutImage(document, callout, signal);
  expect(image.mock.calls.at(-1)?.at(6)).toEqual({ transparentBackground: false });
  await instructionCalloutImage(document, callout, signal, { transparentBackground: true });
  expect(image.mock.calls.at(-1)?.at(6)).toEqual({ transparentBackground: true });
  expect(image).toHaveBeenCalledTimes(2);
  await instructionCalloutImage(document, callout, signal, { transparentBackground: true });
  expect(image).toHaveBeenCalledTimes(2);
  expect(dispose).toHaveBeenCalledTimes(2);
});
