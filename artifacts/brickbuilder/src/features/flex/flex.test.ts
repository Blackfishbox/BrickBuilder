import { describe, expect, it } from "vitest";
import { PerspectiveCamera, Vector3 } from "three";
import { createEmptyDocument } from "@/features/editor/model";
import { createFlexPart, updateFlexPart } from "@/features/editor/ldraw-editing";
import { duplicateSelectionDocument } from "@/features/editor/duplicate-selection";
import { compilePart, hasCompiledPart, reuseGeometryCache } from "@/features/engine/ldraw-geometry";
import { activeConnections, snapFlexEndpoint } from "@/features/connections/engine";
import { importInternal } from "@/features/formats/internal/adapter";
import { detectFlexProfile, resolveFlexSpecForInstance } from "./detect";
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

  it("detects existing flexible library parts such as 73590c01a and converts them on first edit", () => {
    const base = createEmptyDocument("Hose 73590c01a");
    const doc = {
      ...base,
      imported: {
        version: 1 as const,
        edited: false,
        format: "ldr" as const,
        sourceName: "hose.ldr",
        originalBytes: [],
        sourceText: "",
        root: "hose.ldr",
        sections: { "hose.ldr": [] },
        issues: [],
        legalDocuments: [],
        resources: {
          "parts/73590c01a.dat": {
            path: "parts/73590c01a.dat",
            sourceUrl: "https://library.ldraw.org/library/official/parts/73590c01a.dat",
            author: "LDraw",
            license: "CC-BY-4.0" as const,
            content: [
              "0 Hose Flexible 8.5L with Tabless Ends",
              "4 16 -85 -4 -4 85 -4 -4 85 4 4 -85 4 4",
            ].join("\n"),
          },
          "parts/3001.dat": {
            path: "parts/3001.dat",
            sourceUrl: "https://library.ldraw.org/library/official/parts/3001.dat",
            author: "LDraw",
            license: "CC-BY-4.0" as const,
            content: "0 Brick 2 x 4\n4 16 -40 0 -20 40 0 -20 40 24 20 -40 24 20",
          },
        },
        instances: [
          {
            id: "ldraw:hose-1",
            reference: "73590c01a.dat",
            colorCode: "4",
            matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as [number, number, number, number, number, number, number, number, number, number, number, number],
            sourcePath: ["hose.ldr"],
            part: { ldrawId: "73590c01a", name: "Hose Flexible 8.5L with Tabless Ends", status: "resolved" as const },
          },
          {
            id: "ldraw:brick-1",
            reference: "3001.dat",
            colorCode: "1",
            matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 60] as [number, number, number, number, number, number, number, number, number, number, number, number],
            sourcePath: ["hose.ldr"],
            part: { ldrawId: "3001", name: "Brick 2 x 4", status: "resolved" as const },
          },
        ],
      },
    };

    const inferred = resolveFlexSpecForInstance(doc.imported, doc.imported.instances[0]);
    expect(inferred).not.toBeNull();
    expect(inferred?.profile).toBe("hose-smooth");
    expect(inferred?.anchors[0][0]).toBeCloseTo(-85, 1);
    expect(inferred?.anchors[2][0]).toBeCloseTo(85, 1);

    // Pre-compile the unrelated brick before converting/updating the flex hose.
    compilePart(doc.imported, "3001.dat", "1");
    expect(hasCompiledPart(doc.imported, "3001.dat")).toBe(true);

    const bent = updateFlexPart(doc, "ldraw:hose-1", spec => moveFlexAnchor(spec, 1, [0, -30, 0]));
    const bentHose = bent.imported!.instances.find(i => i.id === "ldraw:hose-1")!;
    expect(bentHose.flex?.anchors[1]).toEqual([0, -30, 0]);
    expect(bentHose.part.ldrawId).toBe("73590c01a");

    // Further flex updates keep the unrelated 3001.dat compiled in cache.
    reuseGeometryCache(doc.imported, bent.imported!);
    expect(hasCompiledPart(bent.imported!, "3001.dat")).toBe(true);
    const bentAgain = updateFlexPart(bent, "ldraw:hose-1", spec => moveFlexAnchor(spec, 1, [0, -45, 0]));
    reuseGeometryCache(bent.imported!, bentAgain.imported!);
    expect(hasCompiledPart(bentAgain.imported!, "3001.dat")).toBe(true);
  });

  it("magnetically snaps flex endpoints to nearby brick studs and ignores hidden or self targets", () => {
    const bricks = [
      { id: "b1", type: "brick-2x2" as const, color: "#B40000", x: 5, y: 0, z: 0, rotation: 0 },
    ];
    // Brick 2x2 centered at (5, 0, 0) has studs at (4.5, 1.2, ±0.5) and (5.5, 1.2, ±0.5).
    const nearStud = new Vector3(4.3, 1.15, 0.4);
    const snap = snapFlexEndpoint(undefined, bricks, "ldraw:flex-1", nearStud, 0);
    expect(snap).not.toBeNull();
    expect(snap?.targetId).toBe("b1");
    expect(snap?.worldScene[0]).toBeCloseTo(4.5, 2);
    expect(snap?.worldScene[1]).toBeCloseTo(1.2, 2);
    expect(snap?.worldScene[2]).toBeCloseTo(0.5, 2);

    // Hidden bricks do not attract the endpoint.
    expect(snapFlexEndpoint(undefined, bricks, "ldraw:flex-1", nearStud, 0, new Set(["b1"]))).toBeNull();
    // Out of reach returns null.
    expect(snapFlexEndpoint(undefined, bricks, "ldraw:flex-1", new Vector3(20, 0, 20), 0)).toBeNull();

    // Screen-space pointer snapping works across different 3D depths even when the drag plane hit is far away.
    const camera = new PerspectiveCamera(45, 400 / 300, 0.1, 1000);
    camera.position.set(5, 8, 18);
    camera.lookAt(5, 1, 0);
    camera.updateMatrixWorld();
    const targetStud = new Vector3(4.5, 1.2, 0.5).project(camera);
    const screenX = (targetStud.x * 0.5 + 0.5) * 400;
    const screenY = (-targetStud.y * 0.5 + 0.5) * 300;
    const farDragPlaneHit = new Vector3(4.5, 4, 10);
    const screenSnap = snapFlexEndpoint(undefined, bricks, "ldraw:flex-1", farDragPlaneHit, 0, undefined, 1.25, {
      camera,
      width: 400,
      height: 300,
      screenX: screenX + 4,
      screenY: screenY - 3,
    });
    expect(screenSnap).not.toBeNull();
    expect(screenSnap?.targetId).toBe("b1");
    expect(screenSnap?.worldScene[0]).toBeCloseTo(4.5, 2);
    expect(screenSnap?.worldScene[1]).toBeCloseTo(1.2, 2);
    expect(screenSnap?.worldScene[2]).toBeCloseTo(0.5, 2);
  });

  it("preserves custom anchor count when applying straight, arch, and s-curve presets", () => {
    let spec = createDefaultFlexSpec("hose-smooth");
    spec = insertFlexAnchor(spec, 0).spec;
    spec = insertFlexAnchor(spec, 1).spec;
    expect(spec.anchors).toHaveLength(5);
    expect(applyFlexPathPreset(spec, "straight").anchors).toHaveLength(5);
    expect(applyFlexPathPreset(spec, "arch").anchors).toHaveLength(5);
    expect(applyFlexPathPreset(spec, "s-curve").anchors).toHaveLength(5);
  });

  it("preserves original LDraw end-cap subfiles when bending composite flexible parts like 73590c01a", () => {
    const base = createEmptyDocument("Composite 73590c01a");
    const doc = {
      ...base,
      imported: {
        version: 1 as const,
        edited: false,
        format: "ldr" as const,
        sourceName: "hose.ldr",
        originalBytes: [],
        sourceText: "",
        root: "hose.ldr",
        sections: { "hose.ldr": [] },
        issues: [],
        legalDocuments: [],
        resources: {
          "parts/750.dat": {
            path: "parts/750.dat",
            sourceUrl: "https://library.ldraw.org/library/official/parts/750.dat",
            author: "LDraw",
            license: "CC-BY-4.0" as const,
            content: "0 Hose End\n4 16 -6 -6 0 6 -6 0 6 6 16 -6 6 16\n",
          },
          "parts/73590c01a.dat": {
            path: "parts/73590c01a.dat",
            sourceUrl: "https://library.ldraw.org/library/official/parts/73590c01a.dat",
            author: "LDraw",
            license: "CC-BY-4.0" as const,
            content: [
              "0 Hose Flexible 8.5L with Tabless Ends",
              "1 16 0 0 0 1 0 0 0 1 0 0 0 1 750.dat",
              "1 16 0 0 170 -1 0 0 0 1 0 0 0 -1 750.dat",
              "4 16 -4 -4 16 4 -4 16 4 4 154 -4 4 154",
            ].join("\n"),
          },
        },
        instances: [
          {
            id: "ldraw:composite-73590",
            reference: "73590c01a.dat",
            colorCode: "4",
            color: { hex: "#B40000", alpha: 255 },
            matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as [number, number, number, number, number, number, number, number, number, number, number, number],
            sourcePath: ["hose.ldr"],
            part: { ldrawId: "73590c01a", name: "Hose Flexible 8.5L with Tabless Ends", status: "resolved" as const },
          },
        ],
      },
    };

    const spec = resolveFlexSpecForInstance(doc.imported, doc.imported.instances[0]);
    expect(spec?.startCaps).toHaveLength(1);
    expect(spec?.endCaps).toHaveLength(1);
    expect(spec?.startCaps?.[0].reference).toBe("750.dat");
    expect(spec?.endCaps?.[0].reference).toBe("750.dat");

    const bent = updateFlexPart(doc, "ldraw:composite-73590", s => moveFlexAnchor(s, 1, [0, -35, 85]));
    const updated = bent.imported!.instances[0];
    const generated = bent.imported!.resources[`parts/${updated.reference}`]?.content ?? "";
    const capLines = generated.split("\n").filter(line => line.startsWith("1 ") && line.endsWith("750.dat"));
    expect(capLines).toHaveLength(2);
  });

  it("excludes repeated middle body segments when extracting end caps from any multi-segment flexible part", () => {
    const base = createEmptyDocument("Ribbed hose 78c08");
    const ringLines = Array.from({ length: 12 }, (_, idx) =>
      `1 16 0 0 ${14 + idx * 11} 1 0 0 0 1 0 0 0 1 78.dat`,
    );
    const doc = {
      ...base,
      imported: {
        version: 1 as const,
        edited: false,
        format: "ldr" as const,
        sourceName: "ribbed.ldr",
        originalBytes: [],
        sourceText: "",
        root: "ribbed.ldr",
        sections: { "ribbed.ldr": [] },
        issues: [],
        legalDocuments: [],
        resources: {
          "parts/78a.dat": {
            path: "parts/78a.dat",
            sourceUrl: "https://library.ldraw.org/library/official/parts/78a.dat",
            author: "LDraw",
            license: "CC-BY-4.0" as const,
            content: "0 Ribbed Hose End\n4 16 -5 -5 0 5 -5 0 5 5 14 -5 5 14\n",
          },
          "parts/78.dat": {
            path: "parts/78.dat",
            sourceUrl: "https://library.ldraw.org/library/official/parts/78.dat",
            author: "LDraw",
            license: "CC-BY-4.0" as const,
            content: "0 Ribbed Hose Segment\n4 16 -5 -5 0 5 -5 0 5 5 11 -5 5 11\n",
          },
          "parts/78c08.dat": {
            path: "parts/78c08.dat",
            sourceUrl: "https://library.ldraw.org/library/official/parts/78c08.dat",
            author: "LDraw",
            license: "CC-BY-4.0" as const,
            content: [
              "0 Hose Ribbed 7mm D. 8L",
              "1 16 0 0 0 1 0 0 0 1 0 0 0 1 78a.dat",
              ...ringLines,
              "1 16 0 0 160 -1 0 0 0 1 0 0 0 -1 78a.dat",
            ].join("\n"),
          },
        },
        instances: [
          {
            id: "ldraw:ribbed-78c08",
            reference: "78c08.dat",
            colorCode: "0",
            color: { hex: "#1B2A34", alpha: 255 },
            matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as [number, number, number, number, number, number, number, number, number, number, number, number],
            sourcePath: ["ribbed.ldr"],
            part: { ldrawId: "78c08", name: "Hose Ribbed 7mm D. 8L", status: "resolved" as const },
          },
        ],
      },
    };

    const spec = resolveFlexSpecForInstance(doc.imported, doc.imported.instances[0]);
    expect(spec?.profile).toBe("hose-ribbed");
    expect(spec?.startCaps?.map(c => c.reference)).toEqual(["78a.dat"]);
    expect(spec?.endCaps?.map(c => c.reference)).toEqual(["78a.dat"]);
  });

  it("aligns a snapped hose endpoint straight along the stud axis and releases it when dragged away", () => {
    const base = createDefaultFlexSpec("hose-smooth");
    // Snap start anchor onto a vertical stud (axis pointing straight up: -Y in LDraw).
    const snapped = moveFlexAnchor(base, 0, [-80, 0, 0], [0, -1, 0]);
    expect(snapped.startTangent).toEqual([0, -1, 0]);

    const samples = sampleFlexCurve(snapped, 12);
    const startDir = samples[1].clone().sub(samples[0]).normalize();
    // Curve leaves the snapped stud straight vertically upward (-Y in LDraw).
    expect(startDir.y).toBeLessThan(-0.92);

    // Dragging the endpoint away clears the locked tangent.
    const free = moveFlexAnchor(snapped, 0, [-90, 0, 0], null);
    expect(free.startTangent).toBeUndefined();
  });

  it("snaps a hose end upward out of a 3005 1x1 brick stud and registers an active connection", () => {
    const base = createEmptyDocument("Hose on 1x1");
    const created = createFlexPart(base, "hose-smooth", "#C91A09");
    const withHose = created.document;
    const hose = withHose.imported!.instances[0];
    const brick1x1 = {
      id: "ldraw:brick-3005",
      reference: "3005.dat",
      colorCode: "0",
      color: { hex: "#1B2A34", alpha: 255 },
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as [number, number, number, number, number, number, number, number, number, number, number, number],
      sourcePath: ["model.ldr"],
      part: { ldrawId: "3005", name: "Brick 1 x 1", status: "resolved" as const },
    };
    const doc = {
      ...withHose,
      imported: {
        ...withHose.imported!,
        instances: [...withHose.imported!.instances, brick1x1],
      },
    };

    const camera = new PerspectiveCamera(45, 1, 0.1, 200);
    camera.position.set(0, 6, 8);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const studScreen = new Vector3(0, 0, 0).project(camera);
    const snap = snapFlexEndpoint(
      doc.imported,
      [],
      hose.id,
      new Vector3(0, 0, 0),
      0,
      undefined,
      1.25,
      {
        camera,
        width: 400,
        height: 400,
        screenX: (studScreen.x * 0.5 + 0.5) * 400,
        screenY: (-studScreen.y * 0.5 + 0.5) * 400,
      },
    );

    expect(snap).not.toBeNull();
    expect(snap!.targetId).toBe(brick1x1.id);
    // Outward axis of upright 3005 stud in Three.js scene space MUST point straight UP (+Y), never down.
    expect(snap!.axisWorldScene?.[1]).toBeGreaterThan(0.95);

    // Move hose start anchor onto the exact stud world position in hose-local LDU with outward tangent (0, -1, 0) = UP.
    const studLocalX = snap!.worldScene[0] * 20 - hose.matrix[3];
    const studLocalY = -snap!.worldScene[1] * 20 - hose.matrix[7];
    const studLocalZ = snap!.worldScene[2] * 20 - hose.matrix[11];
    const snappedDoc = updateFlexPart(doc, hose.id, spec =>
      moveFlexAnchor(spec, 0, [studLocalX, studLocalY, studLocalZ], [0, -1, 0]),
    );
    const contacts = activeConnections(snappedDoc.imported!, hose.id);
    expect(contacts.some(c => c.targetId === brick1x1.id)).toBe(true);
  });

  it("routes the hose tube straight out of the end-cap opening instead of through its side wall on 90-degree bends", () => {
    const spec = moveFlexAnchor(
      {
        ...createDefaultFlexSpec("hose-smooth"),
        anchors: [[0, 0, 0], [80, 0, 0], [160, 0, 0]],
        startCaps: [{
          reference: "750.dat",
          colorCode: "16",
          localMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
          insetLdu: 18,
        }],
      },
      0,
      [0, 0, 0],
      [0, -1, 0],
    );

    const content = buildFlexLDrawContent(spec, "flex-cap-exit.dat");
    // First quad ring starts inside the cap opening at y = -14.. -18 directly above (0, 0) with zero sideways offset.
    const firstQuad = content.split("\n").find(line => line.startsWith("4 16 "));
    expect(firstQuad).toBeDefined();
    const nums = firstQuad!.split(/\s+/).slice(2).map(Number);
    const v0 = { x: nums[0], y: nums[1], z: nums[2] };
    const v1 = { x: nums[3], y: nums[4], z: nums[5] };
    const v2 = { x: nums[6], y: nums[7], z: nums[8] };
    const v3 = { x: nums[9], y: nums[10], z: nums[11] };
    // Ring 0 sits at y = -14 (4 LDU inside cap mouth), Ring 1 at y = -18 (exact cap mouth), centered over x = 0, z = 0.
    expect(v0.y).toBeCloseTo(-14, 1);
    expect(Math.abs(v2.y - (-18))).toBeLessThan(1.5);
    expect(Math.abs((v0.x + v1.x) * 0.5)).toBeLessThan(6);
    expect(Math.abs((v2.x + v3.x) * 0.5)).toBeLessThan(6);
  });

  it("maps every flex preset to its real LDraw ID and does not misclassify non-flex 76xxx parts", () => {
    for (const preset of FLEX_PROFILE_LIST) {
      const profile = detectFlexProfile({
        id: `ldraw:preset-${preset.id}`,
        reference: `${preset.ldrawFallbackId}.dat`,
        colorCode: "4",
        color: { hex: "#C91A09", alpha: 255 },
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
        sourcePath: ["BrickBuilder"],
        part: { ldrawId: preset.ldrawFallbackId, name: preset.ldrawPartName, status: "resolved" },
      });
      expect(profile).toBe(preset.id);
    }

    // 76382 is a Minifig Torso and must not be classified as a flexible hose.
    const torso = detectFlexProfile({
      id: "ldraw:torso-76382",
      reference: "76382.dat",
      colorCode: "4",
      color: { hex: "#C91A09", alpha: 255 },
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
      sourcePath: ["BrickBuilder"],
      part: { ldrawId: "76382", name: "Minifig Torso with Arms and Hands", status: "resolved" },
    });
    expect(torso).toBeNull();
  });

  it("preserves the original part identity across repeated flex edits", () => {
    const base = createEmptyDocument("Preserve Identity");
    const doc = {
      ...base,
      imported: {
        version: 1 as const,
        format: "ldr" as const,
        sourceName: "test.ldr",
        originalBytes: [],
        sourceText: "",
        root: "test.ldr",
        sections: { "test.ldr": [] },
        issues: [],
        legalDocuments: [],
        resources: {
          "parts/73590a.dat": {
            path: "parts/73590a.dat",
            sourceUrl: "https://library.ldraw.org/library/official/parts/73590a.dat",
            author: "LDraw",
            license: "CC-BY-4.0" as const,
            content: "0 Hose Flexible 8.5L without Tabs\n4 16 -70 -4 -4 -70 4 -4 70 4 -4 70 -4 -4\n4 16 -70 -4 4 70 -4 4 70 4 4 -70 4 4\n",
          },
        },
        instances: [{
          id: "ldraw:hose-73590a",
          reference: "73590a.dat",
          colorCode: "4",
          color: { hex: "#C91A09", alpha: 255 },
          matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as [number, number, number, number, number, number, number, number, number, number, number, number],
          sourcePath: ["BrickBuilder"],
          part: { ldrawId: "73590a", name: "Hose Flexible 8.5L without Tabs", status: "resolved" as const },
        }],
      },
    };
    const edit1 = updateFlexPart(doc, "ldraw:hose-73590a", spec => moveFlexAnchor(spec, 1, [0, -25, 0]));
    const edit2 = updateFlexPart(edit1, "ldraw:hose-73590a", spec => moveFlexAnchor(spec, 1, [0, -45, 10]));
    const instance = edit2.imported!.instances[0];
    expect(instance.part.ldrawId).toBe("73590a");
    expect(instance.part.name).toBe("Hose Flexible 8.5L without Tabs");
  });

  it("keeps perpendicular string end studs (76384 / 71149k01) upright on a stud instead of rotating them sideways", () => {
    const base = createEmptyDocument("String 76384");
    const doc = {
      ...base,
      imported: {
        version: 1 as const,
        format: "ldr" as const,
        sourceName: "string.ldr",
        originalBytes: [],
        sourceText: "",
        root: "string.ldr",
        sections: { "string.ldr": [] },
        issues: [],
        legalDocuments: [],
        resources: {
          "parts/71149k01.dat": {
            path: "parts/71149k01.dat",
            sourceUrl: "https://library.ldraw.org/library/official/parts/71149k01.dat",
            author: "LDraw",
            license: "CC-BY-4.0" as const,
            content: [
              "0 ~String End Stud",
              "4 16 -8 -4 -8 8 -4 -8 8 8 -8 -8 8 -8",
              "4 16 -8 -4 8 -8 8 8 8 8 8 8 -4 8",
            ].join("\n"),
          },
          "parts/71149k02.dat": {
            path: "parts/71149k02.dat",
            sourceUrl: "https://library.ldraw.org/library/official/parts/71149k02.dat",
            author: "LDraw",
            license: "CC-BY-4.0" as const,
            content: "0 ~String Segment\n4 16 -3 0 -1.5 3 0 -1.5 3 3 -1.5 -3 3 -1.5\n",
          },
          "parts/76384.dat": {
            path: "parts/76384.dat",
            sourceUrl: "https://library.ldraw.org/library/official/parts/76384.dat",
            author: "LDraw",
            license: "CC-BY-4.0" as const,
            content: [
              "0 String Braided 11L with End Studs",
              "1 16 -100 0 0 1 0 0 0 1 0 0 0 1 71149k01.dat",
              "1 16 -60 1.5 0 1 0 0 0 1 0 0 0 1 71149k02.dat",
              "1 16 0 1.5 0 1 0 0 0 1 0 0 0 1 71149k02.dat",
              "1 16 60 1.5 0 1 0 0 0 1 0 0 0 1 71149k02.dat",
              "1 16 100 0 0 1 0 0 0 1 0 0 0 1 71149k01.dat",
            ].join("\n"),
          },
        },
        instances: [{
          id: "ldraw:string-76384",
          reference: "76384.dat",
          colorCode: "4",
          color: { hex: "#C91A09", alpha: 255 },
          matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as [number, number, number, number, number, number, number, number, number, number, number, number],
          sourcePath: ["BrickBuilder"],
          part: { ldrawId: "76384", name: "String Braided 11L with End Studs", status: "resolved" as const },
        }],
      },
    };

    const inferred = resolveFlexSpecForInstance(doc.imported, doc.imported.instances[0]);
    expect(inferred?.profile).toBe("rope");
    expect(inferred?.startCaps?.[0]?.perpendicular).toBe(true);
    expect(inferred?.endCaps?.[0]?.perpendicular).toBe(true);
    expect(inferred?.anchors[0]).toEqual([-100, 8, 0]);
    expect(inferred?.anchors[2]).toEqual([100, 8, 0]);

    // Snap the start end stud onto a vertical brick stud at (0, 0, 0) with upward axis [0, -1, 0].
    const snapped = updateFlexPart(doc, "ldraw:string-76384", spec =>
      moveFlexAnchor(moveFlexAnchor(spec, 1, [40, -35, 30]), 0, [0, 0, 0], [0, -1, 0]),
    );
    const updatedInst = snapped.imported!.instances[0];
    const generated = snapped.imported!.resources[`parts/${updatedInst.reference}`]?.content ?? "";
    const capLines = generated.split("\n").filter(line => line.endsWith("71149k01.dat"));
    expect(capLines.length).toBe(2);
    // Start cap line: 1 <color> x y z a b c d e f g h i 71149k01.dat
    // Matrix column Y is (b, e, h) = indices 6, 9, 12. It must stay vertical (0, 1, 0) — upright on the stud!
    const parts = capLines[0].trim().split(/\s+/);
    const x = Number(parts[2]);
    const y = Number(parts[3]);
    const z = Number(parts[4]);
    const colYx = Number(parts[6]);
    const colYy = Number(parts[9]);
    const colYz = Number(parts[12]);
    expect(x).toBeCloseTo(0, 1);
    expect(y).toBeCloseTo(-8, 1);
    expect(z).toBeCloseTo(0, 1);
    expect(Math.abs(colYx)).toBeLessThan(0.01);
    expect(colYy).toBeCloseTo(1, 2);
    expect(Math.abs(colYz)).toBeLessThan(0.01);

    // Also upgrades legacy saved rope specs that lack the explicit `perpendicular` flag.
    const legacyDoc = {
      ...snapped,
      imported: {
        ...snapped.imported!,
        instances: snapped.imported!.instances.map(inst => ({
          ...inst,
          flex: {
            ...inst.flex!,
            startCaps: [{
              reference: "71149k01.dat",
              colorCode: "16",
              localMatrix: [0, 0, -1, 0, 0, 1, 0, -2, 1, 0, 0, 8] as [number, number, number, number, number, number, number, number, number, number, number, number],
              insetLdu: 14,
            }],
          },
        })),
      },
    };
    const upgraded = updateFlexPart(legacyDoc, "ldraw:string-76384", spec =>
      moveFlexAnchor(spec, 0, [0, 0, 0], [0, -1, 0]),
    );
    const upgradedInst = upgraded.imported!.instances[0];
    expect(upgradedInst.flex?.startCaps?.[0]?.perpendicular).toBe(true);
    const upgradedLine = (upgraded.imported!.resources[`parts/${upgradedInst.reference}`]?.content ?? "")
      .split("\n")
      .find(line => line.endsWith("71149k01.dat"));
    const uParts = upgradedLine!.trim().split(/\s+/);
    expect(Number(uParts[2])).toBeCloseTo(0, 1);
    expect(Number(uParts[3])).toBeCloseTo(-8, 1);
    expect(Number(uParts[9])).toBeCloseTo(1, 2);
  });
});
