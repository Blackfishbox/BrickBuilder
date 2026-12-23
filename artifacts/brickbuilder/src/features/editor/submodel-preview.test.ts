// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
const rendered = vi.fn(() => "data:image/png;base64,");
vi.mock("@/features/instructions/software-render", () => ({
  createSoftwareInstructionRenderer: vi.fn(async () => ({ image: rendered, dispose: vi.fn() })),
}));
import { instructionCalloutImage } from "@/features/instructions/callouts";
import { submodelPreviewDocument } from "./SubmodelControls";
import { createEmptyDocument } from "./model";
import { createGroup, groupViews } from "./groups";

it("previews own submodels made of parts without a source occurrence", async () => {
  const built = createGroup({
    ...createEmptyDocument(),
    bricks: [{ id: "own", type: "brick-2x2", color: "#b40000", x: 0, y: 0, z: 0, rotation: 0 }],
  }, "Own", ["own"], "own-group");
  const group = groupViews(built)[0];
  const isolated = submodelPreviewDocument(built, group)!;
  expect(isolated.bricks.map(brick => brick.id)).toEqual(["own"]);
  await expect(instructionCalloutImage(isolated,
    { id: "submodel:own-group", title: "Own", occurrence: [], partIds: group.partIds },
    new AbortController().signal)).resolves.toBe("data:image/png;base64,");
  expect(rendered).toHaveBeenCalled();
});
