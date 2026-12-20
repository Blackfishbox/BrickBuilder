import { describe, expect, it } from "vitest";
import { createEmptyDocument } from "@/features/editor/model";
import { createFlexPart, updateFlexPart } from "@/features/editor/ldraw-editing";
import { duplicateSelectionDocument } from "@/features/editor/duplicate-selection";
import { compilePart } from "@/features/engine/ldraw-geometry";
import { importInternal } from "@/features/formats/internal/adapter";
import { buildFlexLDrawContent, measureFlexLength, sampleFlexCurve } from "./geometry";
import {
  applyFlexPathPreset,
  insertFlexAnchor,
  moveFlexAnchor,
  nudgeFlexAnchor,
  removeFlexAnchor,
  reverseFlexAnchors,
  setFlexProfile,
  setFlexSag,
  setFlexTargetLength,
  setFlexTension,
} from "./operations";
import { createDefaultFlexSpec, FLEX_MAX_ANCHORS, FLEX_PROFILE_LIST } from "./presets";

describe("Flex-Tool geometry, length control, and document persistence", () => {
  it("generates compilable LDraw geometry for every flexible profile", () => {
    for (const preset of FLEX_PROFILE_LIST) {
      const spec = createDefaultFlexSpec(preset.id);
      const ldraw = buildFlexLDrawContent(spec, `flex-${preset.id}.dat`);
      expect(ldraw).toContain("0 !LDRAW_ORG Part");
      expect(ldraw).toContain("4 16 ");
      expect(ldraw).toContain("3 16 ");

      const doc = createFlexPart(createEmptyDocument("Flex Test"), preset.id, "#B40000", "4");
      const instance = doc.document.imported!.instances[0];
      expect(instance.flex?.profile).toBe(preset.id);
      const surfaces = compilePart(doc.document.imported!, instance.reference, instance.colorCode);
      expect(surfaces.length).toBeGreaterThan(0);
      expect(surfaces[0].positions.length).toBeGreaterThan(36);
    }
  });

  it("matches target length when lengthening with slack or shortening toward the chord", () => {
    const base = createDefaultFlexSpec("hose-smooth");
    const natural = measureFlexLength(base);
    expect(natural.ldu).toBeGreaterThan(140);

    const longer = setFlexTargetLength(base, natural.ldu + 80);
    const longerMetrics = measureFlexLength(longer);
    expect(longerMetrics.ldu).toBeCloseTo(natural.ldu + 80, 0);

    const shorter = setFlexTargetLength(base, 100);
    const shorterMetrics = measureFlexLength(shorter);
    expect(shorterMetrics.ldu).toBeCloseTo(100, 0);

    const cleared = setFlexTargetLength(shorter, undefined);
    expect(cleared.targetLengthLdu).toBeUndefined();
    expect(measureFlexLength(cleared).ldu).toBeCloseTo(natural.ldu, 1);
  });

  it("supports anchor insertion, removal, nudging, path presets, tension, sag, and reversal", () => {
    let spec = createDefaultFlexSpec("rope");
    expect(spec.anchors).toHaveLength(3);

    const inserted = insertFlexAnchor(spec, 0);
    expect(inserted.spec.anchors).toHaveLength(4);
    expect(inserted.insertedIndex).toBe(1);
    spec = inserted.spec;

    spec = moveFlexAnchor(spec, 1, [-20, -40, 15]);
    expect(spec.anchors[1]).toEqual([-20, -40, 15]);

    spec = nudgeFlexAnchor(spec, 1, [10, 0, -5]);
    expect(spec.anchors[1]).toEqual([-10, -40, 10]);

    const removed = removeFlexAnchor(spec, 1);
    expect(removed.spec.anchors).toHaveLength(3);
    spec = removed.spec;

    // Cannot remove below 2 anchors.
    const two = removeFlexAnchor(spec, 1).spec;
    expect(two.anchors).toHaveLength(2);
    expect(removeFlexAnchor(two, 0).spec.anchors).toHaveLength(2);

    // Respects max anchor cap.
    let capped = spec;
    for (let i = 0; i < 25; i++) capped = insertFlexAnchor(capped).spec;
    expect(capped.anchors.length).toBeLessThanOrEqual(FLEX_MAX_ANCHORS);

    // Path presets and modifiers.
    const straight = applyFlexPathPreset(spec, "straight");
    expect(straight.sagLdu).toBe(0);
    const arch = applyFlexPathPreset(straight, "arch");
    expect(arch.anchors[1][1]).toBeLessThan(straight.anchors[1][1]);
    const scurve = applyFlexPathPreset(straight, "s-curve");
    expect(scurve.anchors).toHaveLength(4);

    const taut = setFlexTension(arch, 1);
    const smooth = setFlexTension(arch, 0);
    expect(sampleFlexCurve(taut).length).toBe(sampleFlexCurve(smooth).length);

    const sagged = setFlexSag(straight, 40);
    expect(measureFlexLength(sagged).ldu).toBeGreaterThan(measureFlexLength(straight).ldu);

    const reversed = reverseFlexAnchors(scurve);
    expect(reversed.anchors[0]).toEqual(scurve.anchors[scurve.anchors.length - 1]);
  });

  it("round-trips flexible parts through internal JSON import/export and clones geometry on duplicate", () => {
    const created = createFlexPart(createEmptyDocument("Roundtrip"), "hose-ribbed", "#1B2A34", "0");
    const updated = updateFlexPart(created.document, created.id, spec =>
      setFlexTargetLength(setFlexProfile(moveFlexAnchor(spec, 1, [0, -50, 20]), "hose-pneumatic"), 240),
    );

    const bytes = new TextEncoder().encode(JSON.stringify(updated));
    const reimported = importInternal(bytes);
    const restored = reimported.imported!.instances.find(instance => instance.id === created.id);
    expect(restored?.flex?.profile).toBe("hose-pneumatic");
    expect(restored?.flex?.targetLengthLdu).toBe(240);
    expect(restored?.flex?.anchors[1]).toEqual([0, -50, 20]);

    // Duplicating creates an independent .dat resource so editing the copy does not mutate the original.
    const duplicated = duplicateSelectionDocument(reimported, [created.id]);
    expect(duplicated.ids).toHaveLength(1);
    const copyId = duplicated.ids[0];
    const origInst = duplicated.document.imported!.instances.find(i => i.id === created.id)!;
    const copyInst = duplicated.document.imported!.instances.find(i => i.id === copyId)!;
    expect(copyInst.reference).not.toBe(origInst.reference);

    const editedCopy = updateFlexPart(duplicated.document, copyId, spec => moveFlexAnchor(spec, 1, [0, -90, 0]));
    const afterOrig = editedCopy.imported!.instances.find(i => i.id === created.id)!;
    const afterCopy = editedCopy.imported!.instances.find(i => i.id === copyId)!;
    expect(afterOrig.flex?.anchors[1]).toEqual([0, -50, 20]);
    expect(afterCopy.flex?.anchors[1]).toEqual([0, -90, 0]);
  });
});
