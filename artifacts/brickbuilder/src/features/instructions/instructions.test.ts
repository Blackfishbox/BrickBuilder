import { existsSync, readFileSync } from "node:fs";
import { gunzipSync, unzlibSync, zlibSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyDocument, normalizeDocument } from "../editor/model";
import { parseLDraw } from "../formats/ldraw/parser";
import { readZip, writeZip } from "../formats/zip";
import { exportIO } from "../formats/io/export";
import { exportInternal, importInternal } from "../formats/internal/adapter";
import { builderDatabase, loadProject, saveProject } from "@/storage/database";
import {
  effectiveInstructions, instructionPlanHasNativeStudioStructure, instructionView,
  instructionVisiblePartIds, sourceInstructionPlan, updateInstructions,
} from "./model";
import { readStudioInstructions, writeStudioInstructions } from "./studio";
import { exportInstructionPDF } from "./pdf";
import type { InstructionImageRenderer } from "./render";
import { captureInstructionJointPoses, instructionJointKey, instructionJointPoseMatrices } from "./joint-poses";
import { jointAngle, jointLine, partMatrix } from "../connections/joints";
import { setJointAngle } from "../editor/joint-edit";
import { exportMPD } from "../formats/mpd/export";
import { instructionPlanSchema } from "./types";
import { createSoftwareInstructionRenderer } from "./software-render";
import { instructionCalloutPartIds, instructionHighlightIds } from "./callouts";
import { OrthographicCamera, PerspectiveCamera, Vector3 } from "three";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { PART_PACKAGES, validatePayload } from "../parts/library";
import {
  applyInstructionCameraRotation,
  DEFAULT_INSTRUCTION_PHI,
  DEFAULT_INSTRUCTION_THETA,
  instructionRotationFromCameraPose,
} from "../engine/instruction-camera";
import { applyPdfStepCamera } from "./camera";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fullLDrawLicense = `LDraw attribution: Example Author\n${readFileSync(
  new URL("../../../public/licenses/connections/calicense4.txt", import.meta.url), "utf8",
).trim()}`;
const longSourceNoticeLines = Array.from({ length: 140 }, (_, index) =>
  `NOTICE-LINE-${String(index + 1).padStart(3, "0")}: source terms remain complete and readable.`);
const longLicenseSourceUrl = `https://example.invalid/licenses/${"a".repeat(220)}?version=1&source=credit`;
const accentedLicenseTitle = "Crédit d’auteur — édition française";
const longLicenseTitleMarkers = [
  "LICENSE-TITLE-START",
  ...Array.from({ length: 240 }, (_, index) => `TITLE-SEGMENT-${String(index + 1).padStart(3, "0")}`),
  "LICENSE-TITLE-END",
];
const longLicenseTitle = longLicenseTitleMarkers.join(" ");
const longLicenseBodyToken = `LEGALBODYTOKENSTART${"Q7".repeat(180)}LEGALBODYTOKENEND`;

function expectNoticeLinesOnce(pages: string[], lines: string[]) {
  const pageIndexes = lines.map(line => {
    const matches = pages.flatMap((page, index) => page.includes(line) ? [index] : []);
    expect(matches).toHaveLength(1);
    return matches[0];
  });
  expect(new Set(pageIndexes).size).toBeGreaterThan(1);
  expect(pageIndexes).toEqual([...pageIndexes].sort((a, b) => a - b));
}

function pdfPageTextStreams(bytes: Uint8Array): string[] {
  const output = Buffer.from(bytes).toString("latin1");
  const objects = new Map([...output.matchAll(/(\d+)\s+0\s+obj([\s\S]*?)endobj/g)]
    .map(match => [Number(match[1]), match[2]]));
  return [...objects.values()].filter(body => /\/Type\s*\/Page\b/.test(body)).map(page => {
    const reference = page.match(/\/Contents\s+(\d+)\s+0\s+R/)?.[1];
    const body = reference ? objects.get(Number(reference)) ?? "" : "";
    const stream = body.match(/<<([\s\S]*?)>>\s*stream\r?\n/);
    const length = Number(stream?.[1].match(/\/Length\s+(\d+)\b/)?.[1]);
    if (!stream || !Number.isFinite(length)) return "";
    const start = stream.index! + stream[0].length;
    const content = Buffer.from(body.slice(start, start + length), "latin1");
    return Buffer.from(stream[1].includes("/FlateDecode") ? unzlibSync(content) : content).toString("latin1");
  });
}

async function expectPdfTextWithinPageBounds(bytes: Uint8Array, expected: string) {
  const loadingTask = getDocument({ data: Uint8Array.from(bytes) });
  try {
    const pdf = await loadingTask.promise;
    const matchingPages: Array<{
      text: string;
      items: Array<{ str: string; transform: number[]; width: number; height: number }>;
      width: number;
      height: number;
    }> = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const items = content.items.filter((item): item is typeof item & {
        str: string; transform: number[]; width: number; height: number;
      } => "str" in item);
      const text = items.map(item => item.str).join("");
      if (text.includes(expected)) {
        const viewport = page.getViewport({ scale: 1 });
        matchingPages.push({ text, items, width: viewport.width, height: viewport.height });
      }
    }

    expect(matchingPages).toHaveLength(1);
    expect(matchingPages[0].text.split(expected)).toHaveLength(2);
    const textStart = matchingPages[0].text.indexOf(expected);
    let textOffset = 0;
    const fragments = matchingPages[0].items.filter(item => {
      const itemStart = textOffset;
      textOffset += item.str.length;
      return textOffset > textStart && itemStart < textStart + expected.length;
    });
    expect(fragments.map(item => item.str).join("")).toContain(expected);

    for (const item of fragments) {
      expect(item.transform[4]).toBeGreaterThanOrEqual(0);
      expect(item.transform[4] + item.width).toBeLessThanOrEqual(matchingPages[0].width);
      expect(item.transform[5] - item.height).toBeGreaterThanOrEqual(0);
      expect(item.transform[5]).toBeLessThanOrEqual(matchingPages[0].height);
    }
  } finally {
    await loadingTask.destroy();
  }
}
const line = (id = "3004", x = 0) => `1 4 ${x} 0 0 1 0 0 0 1 0 0 0 1 ${id}.dat`;
function fixture(source = `${line()}\n0 STEP\n${line("3003", 40)}\n0 STEP\n`) {
  const document = createEmptyDocument("Anleitung");
  document.imported = {
    version: 1, format: "io", sourceName: "instructions.io",
    originalBytes: Array.from(writeZip({
      "model.ldr": encode(source), "unknown/custom.dat": new Uint8Array([17, 0, 255]),
      "modelv2.ldr": encode("original Studio variant"), ".info": encode('{"parts":999}'),
    })),
    sourceText: source, ...parseLDraw(source), resources: {}, legalDocuments: [],
  };
  document.instructions = sourceInstructionPlan(document.imported);
  return document;
}
function nestedStudioFixture() {
  const source = [
    "0 FILE main.ldr",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 child.ldr", "0 STEP",
    "1 16 80 0 0 1 0 0 0 1 0 0 0 1 child.ldr", "0 STEP",
    "1 15 0 0 40 1 0 0 0 1 0 0 0 1 3001.dat", "0 STEP",
    "0 FILE child.ldr",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat", "0 STEP",
    "1 1 0 -8 0 1 0 0 0 1 0 0 0 1 3710.dat", "0 STEP",
  ].join("\n");
  const document = fixture(source);
  const sourcePlan = sourceInstructionPlan(document.imported!);
  const indices = [...new Set(sourcePlan.steps.map((step, index) => step.sourceIndex ?? index))];
  const xml = `<Instruction><Pages>${indices.map(index =>
    `<Page><Slot><Step SerializedIndex="${index}"><StepPreview cameraAngle="-0.6154797 0.7853982" modelAngle="0 0 0" cameraScale="125"/></Step></Slot></Page>`
  ).join("")}</Pages></Instruction>`;
  return { document, plan: readStudioInstructions(xml, sourcePlan) };
}

function pdfLinkDestinations(bytes: Uint8Array): string[] {
  const output = Buffer.from(bytes).toString("latin1");
  return [...output.matchAll(/\/Subtype\s*\/Link\b[^>]*\/URI\s*\/URI\s*\(((?:\\.|[^\\)])*)\)/g)]
    .map(match => match[1].replace(/\\([\\()])/g, "$1"));
}

async function pdfReaderLinkDestinations(bytes: Uint8Array): Promise<string[]> {
  const loadingTask = getDocument({ data: Uint8Array.from(bytes) });
  try {
    const pdf = await loadingTask.promise;
    const pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, index) => pdf.getPage(index + 1)));
    const annotations = await Promise.all(pages.map(page => page.getAnnotations()));
    return annotations.flat()
      .filter(annotation => annotation.subtype === "Link" && typeof annotation.url === "string")
      .map(annotation => annotation.url!);
  } finally {
    await loadingTask.destroy();
  }
}

function pdfVisibleUrlFragments(pages: string[], sourceUrl: string) {
  return pages.flatMap((page, pageIndex) =>
    [...page.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)]
      .map(match => ({ fragment: match[1].replace(/\\([\\()])/g, "$1"), pageIndex }))
      .filter(match => match.fragment.length > 8 && sourceUrl.includes(match.fragment)));
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const name = encode(type), body = new Uint8Array(name.length + data.length);
  body.set(name); body.set(data, name.length);
  let checksum = 0xffffffff;
  for (const byte of body) {
    checksum ^= byte;
    for (let bit = 0; bit < 8; bit++) checksum = (checksum >>> 1) ^ (checksum & 1 ? 0xedb88320 : 0);
  }
  const chunk = new Uint8Array(body.length + 8), view = new DataView(chunk.buffer);
  view.setUint32(0, data.length); chunk.set(body, 4); view.setUint32(body.length + 4, (checksum ^ 0xffffffff) >>> 0);
  return chunk;
}

function rasterCanvas(width: number, height: number) {
  const pixels = new Uint8Array(width * height * 4), path: [number, number][] = [], triangleAlphas: number[] = [];
  let fillStyle = "#000000", globalAlpha = 1, filledTriangles = 0;
  const color = () => {
    const rgb = fillStyle.match(/rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)/);
    const hex = fillStyle.match(/^#([0-9a-f]{6})$/i);
    return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] :
      hex ? [0, 2, 4].map(offset => parseInt(hex[1].slice(offset, offset + 2), 16)) : [0, 0, 0];
  };
  const paint = (x: number, y: number, rgba: number[]) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const offset = (y * width + x) * 4;
    for (let channel = 0; channel < 3; channel++) {
      pixels[offset + channel] = Math.round(rgba[channel] * globalAlpha + pixels[offset + channel] * (1 - globalAlpha));
    }
    pixels[offset + 3] = 255;
  };
  const context = {
    get fillStyle() { return fillStyle; }, set fillStyle(value: string) { fillStyle = value; },
    get globalAlpha() { return globalAlpha; }, set globalAlpha(value: number) { globalAlpha = value; },
    strokeStyle: "", lineWidth: 0,
    save() {}, restore() {}, stroke() {},
    fillRect(x: number, y: number, w: number, h: number) {
      const rgba = color();
      for (let py = Math.max(0, Math.floor(y)); py < Math.min(height, Math.ceil(y + h)); py++) {
        for (let px = Math.max(0, Math.floor(x)); px < Math.min(width, Math.ceil(x + w)); px++) paint(px, py, rgba);
      }
    },
    clearRect() { pixels.fill(0); },
    beginPath() { path.length = 0; },
    moveTo(x: number, y: number) { path.push([x, y]); },
    lineTo(x: number, y: number) { path.push([x, y]); },
    closePath() {},
    fill() {
      if (path.length < 3) return;
      filledTriangles++;
      const [a, b, c] = path, area = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
      if (!area) return;
      triangleAlphas.push(globalAlpha);
      const rgba = color();
      const minX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
      const maxX = Math.min(width - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
      const minY = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
      const maxY = Math.min(height - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
      for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5, py = y + 0.5;
        const u = ((b[1] - c[1]) * (px - c[0]) + (c[0] - b[0]) * (py - c[1])) / area;
        const v = ((c[1] - a[1]) * (px - c[0]) + (a[0] - c[0]) * (py - c[1])) / area;
        if (u >= 0 && v >= 0 && u + v <= 1) paint(x, y, rgba);
      }
    },
  };
  const canvas = {
    width, height, getContext: () => context,
    toDataURL() {
      const scanlines = new Uint8Array(height * (width * 4 + 1));
      for (let y = 0; y < height; y++) scanlines.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
      const header = new Uint8Array(13), view = new DataView(header.buffer);
      view.setUint32(0, width); view.setUint32(4, height); header.set([8, 6, 0, 0, 0], 8);
      const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const png = new Uint8Array(signature.length + pngChunk("IHDR", header).length + pngChunk("IDAT", zlibSync(scanlines)).length + pngChunk("IEND", new Uint8Array()).length);
      let offset = 0;
      for (const chunk of [signature, pngChunk("IHDR", header), pngChunk("IDAT", zlibSync(scanlines)), pngChunk("IEND", new Uint8Array())]) {
        png.set(chunk, offset); offset += chunk.length;
      }
      return `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
    },
  };
  return { canvas, get filledTriangles() { return filledTriangles; }, pixels, triangleAlphas };
}

describe("local construction instructions", () => {
  it("reads steps, preserves deliberate empty steps and tracks real instance IDs", () => {
    const doc = fixture(`${line()}\n0 STEP\n0 STEP\n${line()}\n0 ROTSTEP 20 30 40 ABS`);
    expect(doc.instructions!.steps.map(step => step.partIds.length)).toEqual([1, 0, 1]);
    expect(doc.instructions!.steps[2].rotation).toEqual([20, 30, 40]);
    expect(instructionView(doc, doc.instructions!, 0).imported!.instances).toHaveLength(1);
    expect(instructionView(doc, doc.instructions!, 2).imported!.instances).toHaveLength(2);
    expect(sourceInstructionPlan(doc.imported!).steps.map(step => step.id)).toEqual(doc.instructions!.steps.map(step => step.id));
  });

  it("distinguishes identical parts inside repeated submodel occurrences", () => {
    const doc = fixture(`0 FILE main.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 child.ldr\n0 STEP\n1 16 40 0 0 1 0 0 0 1 0 0 0 1 child.ldr\n0 FILE child.ldr\n${line()}\n0 STEP\n`);
    const all = doc.instructions!.steps.flatMap(step => step.partIds);
    expect(new Set(all).size).toBe(2);
    expect(new Set(all)).toEqual(new Set(doc.imported!.instances.map(part => part.id)));
  });

  it("limits callout subassembly views to that occurrence until the plan contains an unscoped step", () => {
    const { document, plan } = nestedStudioFixture();
    const index = plan.steps.findIndex(step => step.sourceAssembly?.[0] === 2);
    expect(index).toBeGreaterThan(0);
    expect(instructionPlanHasNativeStudioStructure(document, plan)).toBe(true);
    const scope = plan.steps[index].sourceAssembly!;
    const built = new Set(plan.steps.slice(0, index + 1).flatMap(step => step.partIds));
    const expected = new Set(document.imported!.instances
      .filter(part => built.has(part.id) && scope.every((value, depth) => part.sourceOccurrence?.[depth] === value))
      .map(part => part.id));
    expect(expected.size).toBeGreaterThan(0);
    expect(instructionVisiblePartIds(document, plan, index)).toEqual(expected);
    expect(instructionView(document, plan, index).imported!.instances.map(part => part.id)).toEqual([...expected]);

    const metadataEdit = { ...plan, edited: true,
      steps: plan.steps.map((step, stepIndex) => stepIndex === index ? { ...step, notes: "camera remains attached" } : step) };
    expect(instructionPlanHasNativeStudioStructure(document, metadataEdit)).toBe(true);
    expect(instructionVisiblePartIds(document, metadataEdit, index)).toEqual(expected);

    const addedStep = { ...plan, edited: true, steps: [...plan.steps,
      { id: "new-step", title: "", notes: "", partIds: [] }] };
    const cumulative = new Set(plan.steps.slice(0, index + 1).flatMap(step => step.partIds));
    expect(instructionPlanHasNativeStudioStructure(document, addedStep)).toBe(false);
    expect(instructionVisiblePartIds(document, addedStep, index)).toEqual(cumulative);
    expect(instructionView(document, addedStep, index).imported!.instances.map(part => part.id).sort())
      .toEqual([...cumulative].sort());
  });

  it("falls back to the normal visible model if a stored subassembly occurrence no longer exists", () => {
    const doc = fixture();
    const ids = doc.imported!.instances.map(part => part.id);
    const plan = { version: 1 as const, edited: false, source: "studio" as const, warnings: [],
      steps: [{ id: "removed-occurrence", title: "", notes: "", partIds: ids, sourceAssembly: [999] }] };
    expect(instructionVisiblePartIds(doc, plan, 0, true)).toEqual(new Set(ids));
  });

  it("shows a separately built subassembly on its own until it is mounted", () => {
    const doc = createEmptyDocument();
    doc.bricks = ["base", "left", "right", "pin"].map((id, x) => ({ id, type: "brick-1x2", color: "#ff0000", x, y: 0, z: 0, rotation: 0 }));
    const assembly = ["left", "right"];
    doc.instructions = { version: 1, edited: true, source: "manual", warnings: [], steps: [
      { id: "1", title: "", notes: "", partIds: ["base"] },
      { id: "2", title: "", notes: "", partIds: ["left"], assemblyPartIds: assembly },
      { id: "3", title: "", notes: "", partIds: ["right"], assemblyPartIds: assembly },
      { id: "4", title: "", notes: "", partIds: ["pin"], mountPartIds: assembly },
    ] };
    const plan = effectiveInstructions(importInternal(exportInternal(doc)));
    expect(plan.steps.map((_, index) => [...instructionVisiblePartIds(doc, plan, index)])).toEqual([
      ["base"], ["left"], ["left", "right"], ["base", "left", "right", "pin"],
    ]);
    expect(instructionHighlightIds(doc, plan.steps[3])).toEqual(new Set(["pin", ...assembly]));
  });

  it("shows a submodel-only parent step as a callout", () => {
    const doc = fixture(`0 FILE main.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 child.ldr\n0 STEP\n0 FILE child.ldr\n${line()}\n0 STEP\n`);
    const insertion = doc.instructions!.steps.at(-1)!;
    expect(insertion.partIds).toEqual([]);
    expect(insertion.callouts).toHaveLength(1);
    expect(insertion.callouts?.[0].title).toBe("child");
    const ids = instructionCalloutPartIds(doc, insertion.callouts![0]);
    expect(ids).toHaveLength(1);
    expect(instructionHighlightIds(doc, insertion)).toEqual(new Set(ids));
  });

  it("reconciles deleted and added parts without duplicating quantities", () => {
    const doc = fixture(), first = doc.imported!.instances[0].id;
    doc.imported!.instances = doc.imported!.instances.slice(1);
    doc.bricks.push({ id: "new", type: "brick-1x2", color: "#ff0000", x: 0, y: 0, z: 0, rotation: 0 });
    const plan = effectiveInstructions(doc);
    expect(plan.steps.flatMap(step => step.partIds)).not.toContain(first);
    expect(plan.steps.at(-1)!.partIds).toContain("new");
    expect(normalizeDocument({ ...doc, instructions: plan }).instructions).toEqual(plan);
  });

  it("preserves occurrence and plan IDs across an internal JSON round trip", () => {
    const doc = fixture();
    doc.instructions!.steps[0].title = "Boden & Räder";
    const restored = importInternal(exportInternal(doc));
    expect(restored.instructions!.steps[0].title).toBe("Boden & Räder");
    expect(new Set(restored.instructions!.steps.flatMap(step => step.partIds))).toEqual(new Set(restored.imported!.instances.map(part => part.id)));
    expect(restored.imported!.instances.map(part => part.id)).toEqual(doc.imported!.instances.map(part => part.id));
  });

  it("preserves separate hinges on the same instances and renders both captured angles in the normal PDF", async () => {
    const doc = createEmptyDocument("Instruction joint poses");
    doc.bricks = [
      { id: "base-instance", type: "brick-2x2", color: "#d75b3f", x: 0, y: 0, z: 0, rotation: 0 },
      { id: "leaf-instance", type: "brick-2x2", color: "#597e91", x: 4, y: 0, z: 0, rotation: 0 },
    ];
    const base = partMatrix(doc, "base-instance")!, leaf = partMatrix(doc, "leaf-instance")!;
    const zero = base.clone().invert().multiply(leaf).toArray();
    const hinges = [{
      kind: "hinge" as const, first: "leaf-instance", second: "base-instance",
      point: [2, 0, 0] as [number, number, number], axis: [0, 1, 0] as [number, number, number],
      zero, side: ["leaf-instance"],
    }, {
      kind: "hinge" as const, first: "leaf-instance", second: "base-instance",
      point: [2, 0, 2] as [number, number, number], axis: [1, 0, 0] as [number, number, number],
      zero, side: ["leaf-instance"],
    }];
    const keys = hinges.map(joint => instructionJointKey(joint));
    expect(new Set(keys).size).toBe(2);
    const neutralPoses = captureInstructionJointPoses({ ...doc, joints: hinges });
    expect(neutralPoses).toHaveLength(2);
    expect(new Set(neutralPoses.map(pose => instructionJointKey(pose.joint)))).toEqual(new Set(keys));
    expect(neutralPoses.map(pose => pose.joint.first)).toEqual(["leaf-instance", "leaf-instance"]);
    expect(neutralPoses.map(pose => pose.joint.point)).toEqual(hinges.map(joint => joint.point));

    const turn = (joint: typeof hinges[number], angle: number) => {
      const line = jointLine(joint, base);
      return setJointAngle({ ...doc, joints: hinges }, {
        key: instructionJointKey(joint), kind: joint.kind, point: line.point, axis: line.axis,
        setting: joint, saved: true, angle: 0, side: joint.side, other: ["base-instance"],
      }, joint.side, angle);
    };
    const poseFor = (joint: typeof hinges[number], angle: number) => {
      const turned = turn(joint, angle);
      const pose = captureInstructionJointPoses(turned)
        .find(candidate => instructionJointKey(candidate.joint) === instructionJointKey(joint));
      expect(pose?.angle).toBeCloseTo(angle);
      return pose!;
    };
    const captured = [poseFor(hinges[0], 90), poseFor(hinges[1], -45)];
    expect(captured.map(pose => instructionJointKey(pose.joint))).toEqual(keys);

    const plan = {
      version: 1 as const, edited: true, source: "manual" as const, warnings: [],
      steps: [
        { id: "pose-open", title: "", notes: "", partIds: ["base-instance", "leaf-instance"] },
        { id: "pose-hinges-combined", title: "", notes: "", partIds: [], jointPoses: captured },
        { id: "pose-hinge-a", title: "", notes: "", partIds: [], jointPoses: [captured[0]] },
        { id: "pose-hinge-b", title: "", notes: "", partIds: [], jointPoses: [captured[1]] },
      ],
    };
    expect(instructionPlanSchema.parse(plan).steps.map(step => step.partIds))
      .toEqual([["base-instance", "leaf-instance"], [], [], []]);
    const restored = importInternal(exportInternal({ ...doc, joints: hinges, instructions: plan }));
    expect(restored.instructions?.steps[1].jointPoses?.map(pose => pose.angle)).toEqual([90, -45]);
    expect(restored.instructions?.steps.map(step => step.partIds)).toEqual(plan.steps.map(step => step.partIds));
    for (const [index, expectedAngle] of [90, -45].entries()) {
      const step = restored.instructions!.steps[index + 2];
      const restoredMatrices = instructionJointPoseMatrices(restored, step.jointPoses);
      expect(jointAngle(step.jointPoses![0].joint, restoredMatrices.get("leaf-instance")!,
        restoredMatrices.get("base-instance")!)).toBeCloseTo(expectedAngle);
    }

    const frames: Uint8Array[] = [];
    let rendered: ReturnType<typeof rasterCanvas> | undefined;
    vi.stubGlobal("document", { createElement: () => {
      rendered = rasterCanvas(200, 152);
      return rendered.canvas;
    } });
    try {
      const thumbnail = `data:image/png;base64,${readFileSync(new URL("../../../public/icons/brickbuilder-512.png", import.meta.url)).toString("base64")}`;
      await exportInstructionPDF({ ...doc, joints: hinges }, plan, { omitBranding: true },
        async (document, signal) => {
          const renderer = await createSoftwareInstructionRenderer(document, signal, { width: 200, height: 152 });
          return {
            image(visible, step, highlightIds, fitAspect, arrows, minimumFrameHeight, style) {
              const image = renderer.image(visible, step, highlightIds, fitAspect, arrows, minimumFrameHeight, style);
              if (step.id === "pose-hinge-a" || step.id === "pose-hinge-b") frames.push(rendered!.pixels.slice());
              return image;
            },
            dispose: () => renderer.dispose(),
          };
        },
        async () => thumbnail,
      );
      expect(frames).toHaveLength(2);
      expect(frames[0]).not.toEqual(frames[1]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects duplicate part assignments and invalid JSON plans", () => {
    const doc = fixture(), plan = structuredClone(doc.instructions!);
    plan.steps[1].partIds.push(plan.steps[0].partIds[0]);
    expect(() => updateInstructions(doc, plan)).toThrow(/nur einem/);
    expect(() => instructionPlanSchema.parse({ ...plan, steps: [] })).toThrow();
  });

  it("retains the exact untouched IO and unknown payloads in edited IO", () => {
    const doc = fixture();
    expect(exportIO(doc)).toEqual(new Uint8Array(doc.imported!.originalBytes));
    const plan = structuredClone(doc.instructions!);
    plan.steps.reverse(); plan.steps[0].title = "Zuerst die Räder"; plan.steps[0].notes = "Vorsichtig zusammenstecken.";
    const edited = updateInstructions(doc, plan), entries = readZip(exportIO(edited));
    expect(entries["unknown/custom.dat"]).toEqual(new Uint8Array([17, 0, 255]));
    expect(entries["modelv2.ldr"]).toBeUndefined();
    expect(decode(entries["BrickBuilder/original/modelv2.ldr"])).toBe("original Studio variant");
    expect(JSON.parse(decode(entries[".info"]))).toEqual({ parts: 999 });
    const text = decode(entries["model.ldr"]), imported = parseLDraw(text);
    const next = sourceInstructionPlan({ ...doc.imported!, ...imported, sourceText: text });
    expect(next.steps.map(step => step.title)).toEqual(plan.steps.map(step => step.title));
    expect(next.steps[0].notes).toBe("Vorsichtig zusammenstecken.");
    expect(imported.instances.map(part => part.reference)).toEqual(["3003.dat", "3004.dat"]);
    expect(imported.instances).toHaveLength(2);
    expect(decode(exportMPD(edited))).toBe(text);
  });

  it("reads and writes supported Studio instruction XML without executing declarations", () => {
    const doc = fixture(), plan = doc.instructions!;
    plan.steps[0].rotation = [0, 90, -45]; plan.steps[0].title = 'Boden < & "Räder"';
    const restored = readStudioInstructions(writeStudioInstructions(plan), { ...plan, steps: plan.steps.map(step => ({ ...step, rotation: undefined, title: "" })) });
    expect(restored.source).toBe("studio");
    expect(restored.steps[0].rotation![1]).toBeCloseTo(90);
    expect(restored.steps[0].studioCameraScale).toBeUndefined();
    expect(restored.steps[0].title).toBe(plan.steps[0].title);
    expect(() => readStudioInstructions('<!DOCTYPE Instruction><Instruction/>', plan)).toThrow();
    expect(() => readStudioInstructions("<Bad/>", plan)).toThrow();
  });

  it("restores camera angles from the legacy Studio attribute", () => {
    const plan = fixture().instructions!;
    const expectedRotation: [number, number, number] = [23, -47, 68];
    const modernXml = writeStudioInstructions({
      ...plan,
      steps: plan.steps.map((step, index) => index === 0 ? { ...step, rotation: expectedRotation } : step),
    });
    const legacyXml = modernXml.replaceAll(' modelAngle="', ' DefaultCameraControlInfo_modelAngle="');
    expect(legacyXml).toContain(' DefaultCameraControlInfo_modelAngle="');
    expect(legacyXml).not.toContain(' modelAngle="');

    const blankPlan = {
      ...plan,
      steps: plan.steps.map(step => ({ ...step, rotation: undefined })),
    };
    const restored = readStudioInstructions(legacyXml, blankPlan);
    const recoveredRotation = restored.steps[0].rotation;
    const pose = (rotation?: [number, number, number]) => {
      const view = new PerspectiveCamera(), target = new Vector3();
      view.position.set(
        Math.sin(DEFAULT_INSTRUCTION_PHI) * Math.sin(DEFAULT_INSTRUCTION_THETA),
        Math.cos(DEFAULT_INSTRUCTION_PHI),
        Math.sin(DEFAULT_INSTRUCTION_PHI) * Math.cos(DEFAULT_INSTRUCTION_THETA),
      );
      view.lookAt(target);
      applyInstructionCameraRotation(view, target, rotation);
      return view;
    };

    expect(recoveredRotation).toBeDefined();
    expect(pose(recoveredRotation).quaternion.angleTo(pose(expectedRotation).quaternion)).toBeLessThan(0.00001);
  });

  it("preserves repeated touch turns at pitch limits through instruction export and restore", () => {
    const doc = fixture(), plan = doc.instructions!;
    let rotation: [number, number, number] | undefined;
    let expectedView: PerspectiveCamera | undefined;
    const pose = (theta: number, phi: number, pivot?: [number, number, number]) => {
      const view = new PerspectiveCamera(), target = new Vector3();
      view.position.set(Math.sin(phi) * Math.sin(theta), Math.cos(phi), Math.sin(phi) * Math.cos(theta));
      view.lookAt(target);
      applyInstructionCameraRotation(view, target, pivot);
      return view;
    };
    for (let turn = 0; turn < 160; turn++) {
      const theta = DEFAULT_INSTRUCTION_THETA + 0.08;
      const phi = turn % 2 === 0 ? 0.25 : 1.42;
      expectedView = pose(theta, phi, rotation);
      rotation = instructionRotationFromCameraPose(theta, phi, rotation);
    }
    plan.steps[0] = { ...plan.steps[0], rotation };

    const blankPlan = {
      ...plan,
      steps: plan.steps.map(step => ({ ...step, rotation: undefined })),
    };
    const restored = readStudioInstructions(writeStudioInstructions(plan), blankPlan);
    const recoveredRotation = restored.steps[0].rotation;
    const recoveredView = pose(DEFAULT_INSTRUCTION_THETA, DEFAULT_INSTRUCTION_PHI, recoveredRotation);

    expect(rotation).toBeDefined();
    expect(rotation!.every(angle => angle >= -180 && angle <= 180)).toBe(true);
    expect(recoveredRotation).toBeDefined();
    expect(recoveredRotation!.every(angle => angle >= -180 && angle <= 180)).toBe(true);
    expect(recoveredView.quaternion.angleTo(expectedView!.quaternion)).toBeLessThan(0.00001);
  });

  it("includes newly built parts in the final exported step", () => {
    const doc = fixture();
    doc.bricks.push({ id: "added", type: "brick-1x2", color: "#123456", x: 0, y: 0, z: 0, rotation: 0 });
    const parsed = parseLDraw(decode(readZip(exportIO(doc))["model.ldr"]));
    const plan = sourceInstructionPlan({ ...doc.imported!, ...parsed });
    expect(parsed.instances).toHaveLength(3);
    expect(plan.steps.map(step => step.partIds.length)).toEqual([1, 2]);
  });

  it("retains inline surfaces when rewriting instruction steps", () => {
    const doc = fixture(`${line()}\n3 4 0 0 0 20 0 0 0 20 0\n`);
    const edited = updateInstructions(doc, doc.instructions!);
    const text = decode(readZip(exportIO(edited))["model.ldr"]);
    expect(text).toContain("3 4 0 0 0 20 0 0 0 20 0");
    expect(parseLDraw(text).instances).toHaveLength(1);
    expect(doc.imported!.originalBytes.length).toBeGreaterThan(0);
  });

  it("exports a real paginated PDF and disposes the image renderer", async () => {
    const doc = fixture(), dispose = vi.fn();
    const png = `data:image/png;base64,${readFileSync(new URL("../../../public/icons/brickbuilder-512.png", import.meta.url)).toString("base64")}`;
    const counts: number[] = [];
    const image = vi.fn<InstructionImageRenderer["image"]>((visible) => {
      counts.push(visible.size); return png;
    }), progress = vi.fn();
    const bytes = await exportInstructionPDF(doc, doc.instructions!, { onProgress: progress }, async () => ({ image, dispose }));
    expect(decode(bytes.slice(0, 8))).toContain("%PDF-1.");
    expect(decode(bytes)).toContain("/Count 4");
    const pageStreams = pdfPageTextStreams(bytes);
    expect(pageStreams).toHaveLength(4);
    pageStreams.forEach(stream => expect(stream).toContain("Anleitung gerendert mit BrickBuilder"));
    expect(pageStreams[3]).toContain("Gesamtteileliste");
    expect(image).toHaveBeenCalledTimes(3);
    expect(counts).toEqual([1, 2, 2]);
    expect(image.mock.calls[2][1].rotation).toEqual([0, 0, 0]);
    expect(image.mock.calls[2][6]).toEqual({ transparentBackground: true, studioEdges: true });
    expect(dispose).toHaveBeenCalledOnce();
    expect(progress).toHaveBeenLastCalledWith(2, 2);
  });

  it("prints insertion-route warnings with their affected part and omits them for clear steps", async () => {
    const doc = fixture();
    const plan = structuredClone(doc.instructions!);
    const warnedPart = plan.steps[0].partIds[0]!;
    plan.steps[0].insertionWarningPartIds = [warnedPart];
    const png = `data:image/png;base64,${readFileSync(new URL("../../../public/icons/brickbuilder-512.png", import.meta.url)).toString("base64")}`;
    const bytes = await exportInstructionPDF(doc, plan, { locale: "en" },
      async () => ({ image: () => png, dispose: vi.fn() }));
    const pages = pdfPageTextStreams(bytes);

    expect(pages[0]).toContain("Insertion route could not be verified for:");
    expect(pages[0]).toContain("LDraw 3004");
    expect(pages[1]).not.toContain("Insertion route could not be verified for:");

    const clearPlan = structuredClone(doc.instructions!);
    const clearBytes = await exportInstructionPDF(doc, clearPlan, { locale: "en" },
      async () => ({ image: () => png, dispose: vi.fn() }));
    expect(pdfPageTextStreams(clearBytes).join("\n")).not.toContain("Insertion route could not be verified for:");
  });

  it("uses the visible Studio preview orientation in the normal PDF export", async () => {
    const doc = fixture();
    const plan = sourceInstructionPlan(doc.imported!);
    const xml = `<Instruction><Pages>${plan.steps.map((_, index) =>
      `<Page><Slot><Step SerializedIndex="${index}"><StepPreview cameraAngle="-0.6154797 0.7853982" modelAngle="0.2 -0.4 0.7" cameraScale="125" TargetPos="40 20 -60"/></Step></Slot></Page>`
    ).join("")}</Pages></Instruction>`;
    doc.instructions = readStudioInstructions(xml, plan);
    const png = `data:image/png;base64,${readFileSync(new URL("../../../public/icons/brickbuilder-512.png", import.meta.url)).toString("base64")}`;
    const image = vi.fn<InstructionImageRenderer["image"]>(() => png);
    const renderer = { image, dispose: vi.fn() };

    await exportInstructionPDF(doc, doc.instructions, { omitBranding: true }, async () => renderer, async () => png);

    const step = image.mock.calls.find(([, rendered]) => rendered.id !== "completed-model-overview")?.[1];
    expect(step?.studioViewRotation).toEqual(doc.instructions?.steps[0].studioViewRotation);
    expect(step?.studioCameraScale).toBe(125);
    expect(step?.studioCameraTarget).toEqual([2, -1, 3]);
    expect(image.mock.calls[0][6]).toMatchObject({ useStudioPreviewCamera: true });
  });

  it("hides unrelated occurrences from normal PDF images inside a subassembly", async () => {
    const { document, plan } = nestedStudioFixture();
    const index = plan.steps.findIndex(step => step.sourceAssembly?.[0] === 2);
    const step = plan.steps[index];
    const expected = instructionVisiblePartIds(document, plan, index);
    const png = `data:image/png;base64,${readFileSync(new URL("../../../public/icons/brickbuilder-512.png", import.meta.url)).toString("base64")}`;
    const image = vi.fn<InstructionImageRenderer["image"]>(() => png);
    const renderer = { image, dispose: vi.fn() };

    await exportInstructionPDF(document, plan, { omitBranding: true }, async () => renderer, async () => png);

    const subassemblyCall = image.mock.calls.find(([, rendered]) => rendered.id === step.id);
    expect(subassemblyCall?.[0]).toEqual(expected);
    expect(subassemblyCall?.[0].size).toBeGreaterThan(0);
  });

  it("includes saved LDraw attribution and license records without changing the project", async () => {
    const doc = fixture();
    const [first, second] = doc.imported!.instances;
    const firstMatrix = partMatrix(doc, first.id)!, secondMatrix = partMatrix(doc, second.id)!;
    doc.instructions!.steps[0].jointPoses = [{
      joint: {
        kind: "hinge", first: first.id, second: second.id, point: [0, 0, 0], axis: [0, 1, 0],
        zero: secondMatrix.clone().invert().multiply(firstMatrix).toArray(), side: [first.id],
      },
      angle: 25,
    }];
    const savedJointPoses = structuredClone(doc.instructions!.steps[0].jointPoses);
    const records = [{
      name: "LDraw license record",
      sourceUrl: "https://library.ldraw.org/library/official/CAlicense4.txt",
      content: fullLDrawLicense,
    }, {
      name: "Extended source notice",
      sourceUrl: "",
      content: longSourceNoticeLines.join("\n"),
    }, {
      name: "Wrapped source notice",
      sourceUrl: longLicenseSourceUrl,
      content: "",
    }, {
      name: "Unbroken legal body term",
      sourceUrl: "",
      content: longLicenseBodyToken,
    }, {
      name: longLicenseTitle,
      sourceUrl: "",
      content: "",
    }, {
      name: accentedLicenseTitle,
      sourceUrl: "",
      content: "",
    }];
    doc.imported!.legalDocuments = structuredClone(records);
    doc.imported!.resources["parts/3004.dat"] = {
      path: "parts/3004.dat",
      sourceUrl: "https://library.ldraw.org/library/official/parts/3004.dat",
      author: "Part Author",
      license: "CC-BY-4.0",
      content: "0 part geometry",
    };
    const savedRecords = structuredClone(doc.imported!.legalDocuments);
    const savedResources = structuredClone(doc.imported!.resources);
    await builderDatabase.open();
    await saveProject(doc);
    builderDatabase.close();
    await builderDatabase.open();
    const stored = (await loadProject(doc.id))!;
    expect(stored.imported!.legalDocuments).toEqual(savedRecords);
    expect(stored.imported!.resources).toEqual(savedResources);
    expect(stored.instructions!.steps[0].jointPoses).toEqual(savedJointPoses);
    const restored = importInternal(exportInternal(stored));
    expect(restored.imported!.legalDocuments).toContainEqual(savedRecords[0]);
    expect(restored.imported!.resources).toEqual(savedResources);
    expect(restored.instructions!.steps[0].jointPoses).toEqual(savedJointPoses);
    const restoredRecords = structuredClone(restored.imported!.legalDocuments);
    const restoredResources = structuredClone(restored.imported!.resources);
    const png = `data:image/png;base64,${readFileSync(new URL("../../../public/icons/brickbuilder-512.png", import.meta.url)).toString("base64")}`;
    const bytes = await exportInstructionPDF(restored, restored.instructions!, { locale: "de" },
      async () => ({ image: () => png, dispose: vi.fn() }));
    const pages = pdfPageTextStreams(bytes);
    const creditPages = pages.filter(page => page.includes("Gespeicherte Quellen und Lizenzen"));

    expect(creditPages.length).toBeGreaterThan(1);
    expect(creditPages[0]).toContain("Gespeicherte Quellen und Lizenzen");
    expect(creditPages.slice(1).every(page =>
      page.includes("Gespeicherte Quellen und Lizenzen \\(Fortsetzung\\)"))).toBe(true);
    expect(creditPages[0]).toContain("Herkunft der Geometriedateien");
    expect(creditPages[0]).toContain("LDraw license record");
    expect(creditPages[0]).toContain("https://library.ldraw.org/library/official/CAlicense4.txt");
    expect(pdfLinkDestinations(bytes)).toContain("https://library.ldraw.org/library/official/CAlicense4.txt");
    expect(pdfLinkDestinations(bytes)).toContain("https://library.ldraw.org/library/official/parts/3004.dat");
    expect(pdfLinkDestinations(bytes)).toContain(longLicenseSourceUrl);
    expect(creditPages[0]).toContain("Example Author");
    expect(creditPages.some(page =>
      page.includes("Quelle:") && page.includes("https://library.ldraw.org/library/official/CAlicense4.txt"))).toBe(true);
    expect(creditPages.some(page =>
      page.includes("Quelle:") && page.includes("https://library.ldraw.org/library/official/parts/3004.dat"))).toBe(true);
    expect(pages.join("\n")).toContain("LDraw license record");
    expect(pages.join("\n")).toContain("https://library.ldraw.org/library/official/CAlicense4.txt");
    expect(pages.join("\n")).toContain("Example Author");
    expect(pages.join("\n")).toContain("Attribution 4.0 International");
    expect(creditPages.some(page =>
      page.includes("Creative Commons Attribution 4.0 International Public License"))).toBe(true);
    expect(creditPages.some(page => page.includes("Section 1 -- Definitions."))).toBe(true);
    expect(creditPages.some(page => page.includes("Section 5 -- Disclaimer of Warranties"))).toBe(true);
    expect(creditPages.some(page => page.includes("Creative Commons may be contacted at"))).toBe(true);
    expect(creditPages.some(page => page.includes("creativecommons.org."))).toBe(true);
    expectNoticeLinesOnce(creditPages, longSourceNoticeLines);
    expectNoticeLinesOnce(creditPages, longLicenseTitleMarkers);
    await expectPdfTextWithinPageBounds(bytes, accentedLicenseTitle);
    await expectPdfTextWithinPageBounds(bytes, longLicenseBodyToken);
    expect(pages.join("\n")).toContain("Part Author");
    expect(pages.join("\n")).toContain("CC-BY-4.0");
    expect(pages.join("\n")).toContain("parts/3004.dat");
    expect(pages.join("\n")).toContain("https://library.ldraw.org/library/official/parts/3004.dat");
    expect(restored.imported!.legalDocuments).toEqual(restoredRecords);
    expect(restored.imported!.resources).toEqual(restoredResources);
  });

  it("keeps every wrapped source-link fragment clickable across a credits page break", async () => {
    const doc = fixture();
    const sourceUrl = `https://example.invalid/page-break/${"wrapped".repeat(55)}?version=1&source=credit`;
    const fillers = Array.from({ length: 57 }, (_, index) => {
      const path = `parts/${String(index).padStart(3, "0")}.dat`;
      return [path, { path, sourceUrl: "", author: "Test", license: "CC0-1.0", content: "" }];
    });
    doc.imported!.resources = Object.fromEntries(fillers);
    doc.imported!.legalDocuments = [{ name: "", sourceUrl, content: "" }];

    const png = `data:image/png;base64,${readFileSync(new URL("../../../public/icons/brickbuilder-512.png", import.meta.url)).toString("base64")}`;
    const bytes = await exportInstructionPDF(doc, doc.instructions!, { locale: "de" },
      async () => ({ image: () => png, dispose: vi.fn() }));
    const pages = pdfPageTextStreams(bytes);
    const creditPages = pages.filter(page => page.includes("Gespeicherte Quellen und Lizenzen"));
    const fragments = pdfVisibleUrlFragments(creditPages, sourceUrl);

    expect(new Set(fragments.map(fragment => fragment.pageIndex)).size).toBeGreaterThan(1);
    expect(fragments.map(fragment => fragment.fragment).join("")).toBe(sourceUrl);
    expect(pdfLinkDestinations(bytes)).toEqual(Array(fragments.length).fill(sourceUrl));
    expect(await pdfReaderLinkDestinations(bytes)).toEqual(Array(fragments.length).fill(sourceUrl));
  });

  it("preserves PDF-special and escaped characters in source links", async () => {
    const doc = fixture();
    const geometryUrl = "https://example.invalid/source/(edition)/file%28draft%29.pdf?next=%3F&part=2#section";
    const documentUrl = "https://example.invalid/parts/(3004)/geometry%5Ctest.dat?x=100%25&y=a%2Fb";
    doc.imported!.resources["parts/3004.dat"] = {
      path: "parts/3004.dat",
      sourceUrl: geometryUrl,
      author: "Test",
      license: "CC0-1.0",
      content: "0 source-link test geometry",
    };
    doc.imported!.legalDocuments = [{ name: "Source link test", sourceUrl: documentUrl, content: "" }];

    const png = `data:image/png;base64,${readFileSync(new URL("../../../public/icons/brickbuilder-512.png", import.meta.url)).toString("base64")}`;
    const bytes = await exportInstructionPDF(doc, doc.instructions!, { locale: "en" },
      async () => ({ image: () => png, dispose: vi.fn() }));
    const pages = pdfPageTextStreams(bytes);
    const expectedDestinations: string[] = [];

    for (const sourceUrl of [geometryUrl, documentUrl]) {
      const fragments = pdfVisibleUrlFragments(pages, sourceUrl);
      expect(fragments.map(fragment => fragment.fragment).join("")).toBe(sourceUrl);
      expectedDestinations.push(...Array(fragments.length).fill(sourceUrl));
    }

    expect(pdfLinkDestinations(bytes)).toEqual(expectedDestinations);
    expect(await pdfReaderLinkDestinations(bytes)).toEqual(expectedDestinations);
  });

  it("omits footer branding from all normal PDF pages when requested", async () => {
    const doc = fixture();
    const png = `data:image/png;base64,${readFileSync(new URL("../../../public/icons/brickbuilder-512.png", import.meta.url)).toString("base64")}`;
    const bytes = await exportInstructionPDF(doc, doc.instructions!, { omitBranding: true },
      async () => ({ image: () => png, dispose: vi.fn() }));
    const streams = pdfPageTextStreams(bytes);
    expect(streams).toHaveLength(4);
    streams.forEach(stream => expect(stream).not.toContain("BrickBuilder"));
  });

  it("omits step names and keeps every part, callout, and long note across PDF continuation pages", async () => {
    const source = Array.from({ length: 50 }, (_, index) =>
      `1 4 ${index * 40} 0 0 1 0 0 0 1 0 0 0 1 test-part-${String(index).padStart(2, "0")}.dat`,
    ).join("\n");
    const doc = fixture(source), step = doc.instructions!.steps[0];
    step.title = ["MaxTitle", ...Array.from({ length: 15 }, (_, index) => `Section${String(index + 1).padStart(2, "0")}`), "X"].join(" ");
    step.notes = Array.from({ length: 37 }, (_, index) =>
      `NOTE-CONTENT-${String(index).padStart(3, "0")} continues beyond the diagram and must remain readable.`,
    ).join(" ");
    const longCalloutName = "Callout 03 North Tower Reinforced Upper-Floor Corner Window Assembly";
    step.callouts = Array.from({ length: 16 }, (_, index) => ({
      id: `callout-${index}`,
      title: index === 3 ? longCalloutName : `Callout ${String(index).padStart(2, "0")}`,
      occurrence: [index],
    }));
    const png = `data:image/png;base64,${readFileSync(new URL("../../../public/icons/brickbuilder-512.png", import.meta.url)).toString("base64")}`;
    const bytes = await exportInstructionPDF(doc, doc.instructions!, {}, async () => ({
      image: () => png, dispose: vi.fn(),
    }), async () => png, async () => png);
    const output = Buffer.from(bytes).toString("latin1");
    const objects = new Map([...output.matchAll(/(\d+)\s+0\s+obj([\s\S]*?)endobj/g)]
      .map(match => [Number(match[1]), match[2]]));
    const pageContentRefs = [...objects.values()]
      .filter(body => /\/Type\s*\/Page\b/.test(body))
      .map(body => body.match(/\/Contents\s+(\d+)\s+0\s+R/)?.[1])
      .filter((reference): reference is string => !!reference);
    const pageTexts = pageContentRefs
      .map(reference => {
        const body = objects.get(Number(reference)) ?? "";
        const stream = body.match(/<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/);
        if (!stream) return "";
        const bytes = Buffer.from(stream[2], "latin1");
        return Buffer.from(stream[1].includes("/FlateDecode") ? unzlibSync(bytes) : bytes).toString("latin1");
      });
    const textY = (pageIndex: number, marker: string) => {
      const block = pageTexts[pageIndex].match(/BT[\s\S]*?ET/g)?.find(candidate => candidate.includes(marker));
      expect(block, `missing visible PDF text: ${marker}`).toBeDefined();
      return Number(block!.match(/[\d.]+\s+([\d.]+)\s+Td/)?.[1]);
    };
    expect(decode(bytes.slice(0, 8))).toContain("%PDF-1.");
    expect(output).toContain("/Count 9");
    expect(pageTexts).toHaveLength(9);
    expect(pageTexts.join("\n")).not.toContain("MaxTitle");
    expect(pageTexts.join("\n")).not.toContain("(1.");
    const contentMarkers = [
      "Teile und Baugruppen in diesem Schritt",
      "NOTE-CONTENT-036",
      "Callout 03",
      "Callout 15",
      "LDraw test-part-06",
      "LDraw test-part-42",
    ];
    contentMarkers.forEach((marker, pageIndex) => expect(textY(pageIndex, marker)).toBeGreaterThan(0));
    expect(pageTexts[0]).toContain("Teile und Baugruppen in diesem Schritt");
    expect(pageTexts[1]).toContain("Hinweise \\(Fortsetzung\\)");
    expect(pageTexts[1]).toContain("NOTE-CONTENT-036");
    expect(pageTexts[2]).toContain("Baugruppen \\(Fortsetzung\\)");
    expect(pageTexts[2]).toContain("Callout 03");
    const longNameWords = longCalloutName.split(" ").slice(2);
    const longNamePositions = longNameWords.map(word => pageTexts[2].indexOf(word));
    expect(longNamePositions.every(position => position >= 0)).toBe(true);
    expect(longNamePositions).toEqual([...longNamePositions].sort((left, right) => left - right));
    expect(pageTexts[2]).toContain("Callout 14");
    expect(pageTexts[3]).toContain("Baugruppen \\(Fortsetzung\\)");
    expect(pageTexts[3]).toContain("Callout 15");
    expect(pageTexts[4]).toContain("Teile \\(Fortsetzung\\)");
    expect(pageTexts[4]).toContain("LDraw test-part-06");
    expect(pageTexts[4]).toContain("LDraw test-part-41");
    expect(pageTexts[5]).toContain("Teile \\(Fortsetzung\\)");
    expect(pageTexts[5]).toContain("LDraw test-part-42");
    expect(pageTexts[5]).toContain("LDraw test-part-49");
    const text = pageTexts.join("\n");
    expect(text).toContain("NOTE-CONTENT-000");
    for (let index = 0; index < 50; index++) {
      expect(text).toContain(`LDraw test-part-${String(index).padStart(2, "0")}`);
    }
    for (let index = 0; index < 16; index++) {
      expect(text).toContain(`Callout ${String(index).padStart(2, "0")}`);
    }
  });

  it("exports resolved official LDraw geometry as a PDF diagram with readable quantities", async () => {
    const manifest = PART_PACKAGES.find(pkg => pkg.id === "ldraw-bricks")!;
    const bytes = readFileSync(new URL(`../../../public/${manifest.url}`, import.meta.url));
    const parsed = JSON.parse(new TextDecoder().decode(
      manifest.compression === "gzip" ? gunzipSync(bytes) : bytes,
    ));
    const packageData = validatePayload(parsed, manifest);
    const doc = fixture(`${line("3004", 0)}\n${line("3004", 40)}\n0 STEP\n${line("3004", 80)}\n`);
    doc.imported!.resources = Object.fromEntries(packageData.files.map(file => [file.path, file]));
    for (const part of doc.imported!.instances) part.part.status = "resolved";
    const partGeometry = createSoftwareInstructionRenderer;
    const canvases: ReturnType<typeof rasterCanvas>[] = [];
    vi.stubGlobal("document", {
      createElement: () => {
        const rendered = rasterCanvas(200, 152);
        canvases.push(rendered);
        return rendered.canvas;
      },
    });
    try {
      const renderPart = async (document: typeof doc, entry: Parameters<typeof import("./parts").instructionPartImage>[1], signal: AbortSignal) => {
        const renderer = await partGeometry(document, signal, { width: 120, height: 91, minRadius: 0.01 });
        try { return renderer.image(new Set([entry.part.id]), { id: "part", title: "", notes: "", partIds: [entry.part.id] }); }
        finally { renderer.dispose(); }
      };
      const pdf = await exportInstructionPDF(doc, doc.instructions!, {}, (document, signal) =>
        createSoftwareInstructionRenderer(document, signal, { width: 200, height: 152 }),
        renderPart,
      );
      const output = Buffer.from(pdf).toString("latin1");
      const objectStreams: string[] = [];
      const streamPattern = /<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g;
      for (const match of output.matchAll(streamPattern)) {
        if (match[1].includes("/FlateDecode")) {
          objectStreams.push(Buffer.from(unzlibSync(Buffer.from(match[2], "latin1"))).toString("latin1"));
        }
      }
      const text = objectStreams.join("\n");
      expect(doc.imported!.resources["parts/3004.dat"].content).toContain("0 !LDRAW_ORG Part");
      expect(decode(pdf.slice(0, 8))).toContain("%PDF-1.");
      expect(output).toContain("/Subtype /Image");
      expect(canvases.length).toBeGreaterThanOrEqual(3);
      expect(canvases[0].filledTriangles).toBeGreaterThan(0);
      expect(canvases[0].pixels.some((value, index) => index % 4 !== 3 && value !== 255)).toBe(true);
      expect(text).toContain("2×");
      expect(text).toContain("LDraw 3004");
      expect(text).toContain("2 neue Teile");
      expect(text).toContain("3 Teile bis zu diesem Schritt");
      expect(text).toContain("1 neues Teil");
    } finally { vi.unstubAllGlobals(); }
  });

  it("embeds visible cumulative model diagrams separately from step-part thumbnails", async () => {
    const manifest = PART_PACKAGES.find(pkg => pkg.id === "ldraw-bricks")!;
    const bytes = readFileSync(new URL(`../../../public/${manifest.url}`, import.meta.url));
    const parsed = JSON.parse(new TextDecoder().decode(
      manifest.compression === "gzip" ? gunzipSync(bytes) : bytes,
    ));
    const packageData = validatePayload(parsed, manifest);
    const doc = fixture(`${line("3004", 0)}\n${line("3004", 40)}\n0 STEP\n${line("3004", 80)}\n`);
    doc.imported!.resources = Object.fromEntries(packageData.files.map(file => [file.path, file]));
    for (const part of doc.imported!.instances) part.part.status = "resolved";
    const frames: { ids: string[]; pixels: Uint8Array; triangles: number }[] = [];
    let rendered: ReturnType<typeof rasterCanvas> | undefined;
    vi.stubGlobal("document", {
      createElement: () => {
        rendered = rasterCanvas(200, 152);
        return rendered.canvas;
      },
    });
    try {
      const thumbnail = `data:image/png;base64,${readFileSync(new URL("../../../public/icons/brickbuilder-512.png", import.meta.url)).toString("base64")}`;
      const pdf = await exportInstructionPDF(
        doc,
        doc.instructions!,
        {},
        async (document, signal) => {
          const renderer = await createSoftwareInstructionRenderer(document, signal, { width: 200, height: 152 });
          return {
            image(visible, step, highlightIds) {
              const image = renderer.image(visible, step, highlightIds);
              frames.push({
                ids: [...visible],
                pixels: rendered!.pixels.slice(),
                triangles: rendered!.filledTriangles,
              });
              return image;
            },
            dispose: () => renderer.dispose(),
          };
        },
        async () => thumbnail,
      );
      const output = Buffer.from(pdf).toString("latin1");
      const imageObjects = [...output.matchAll(/<<([\s\S]*?)\/Subtype\s*\/Image\b([\s\S]*?)>>/g)]
        .map(match => `${match[1]}${match[2]}`);
      const modelImages = imageObjects.filter(body => /\/Width\s+200\b/.test(body) && /\/Height\s+152\b/.test(body));
      const pdfText = [...output.matchAll(/<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g)]
        .filter(match => match[1].includes("/FlateDecode"))
        .map(match => Buffer.from(unzlibSync(Buffer.from(match[2], "latin1"))).toString("latin1"))
        .join("\n");
      const nonWhitePixels = (pixels: Uint8Array) => {
        let count = 0;
        for (let index = 0; index < pixels.length; index += 4) {
          if (pixels[index] < 250 || pixels[index + 1] < 250 || pixels[index + 2] < 250) count++;
        }
        return count;
      };
      expect(decode(pdf.slice(0, 8))).toContain("%PDF-1.");
      expect(doc.imported!.resources["parts/3004.dat"].content).toContain("0 !LDRAW_ORG Part");
      expect(frames).toHaveLength(3);
      expect(frames.map(frame => frame.ids)).toEqual([
        doc.imported!.instances.slice(0, 2).map(part => part.id),
        doc.imported!.instances.map(part => part.id),
        doc.imported!.instances.map(part => part.id),
      ]);
      expect(frames.every(frame => frame.triangles > 0)).toBe(true);
      expect(frames.every(frame => nonWhitePixels(frame.pixels) > 0)).toBe(true);
      expect(nonWhitePixels(frames[1].pixels)).toBeGreaterThan(nonWhitePixels(frames[0].pixels));
      expect(modelImages).toHaveLength(2);
      expect(output).toContain("/Subtype /Image");
      expect(pdfText).toContain("LDraw 3004");
      expect(pdfText).toContain("2×");
    } finally { vi.unstubAllGlobals(); }
  });

  it("keeps resolved transparent LDraw parts visible in highlighted PDF steps", async () => {
    const manifest = PART_PACKAGES.find(pkg => pkg.id === "ldraw-default-details")!;
    const bytes = readFileSync(new URL(`../../../public/${manifest.url}`, import.meta.url));
    const parsed = JSON.parse(new TextDecoder().decode(
      manifest.compression === "gzip" ? gunzipSync(bytes) : bytes,
    ));
    const packageData = validatePayload(parsed, manifest);
    const source = "1 43 0 0 0 1 0 0 0 1 0 0 0 1 2494.dat\n0 STEP\n";
    const doc = fixture(source);
    doc.imported!.resources = Object.fromEntries(packageData.files.map(file => [file.path, file]));
    for (const part of doc.imported!.instances) part.part.status = "resolved";
    doc.bricks.push({
      id: "earlier-solid", type: "brick-1x2", color: "#d75b3f",
      x: -3, y: 0, z: 0, rotation: 0,
    });
    const glassId = doc.imported!.instances[0].id;
    doc.instructions = {
      version: 1, edited: false, source: "manual", warnings: [],
      steps: [
        { id: "base", title: "Base", notes: "", partIds: ["earlier-solid"] },
        { id: "transparent-glass", title: "Glass", notes: "", partIds: [glassId] },
      ],
    };
    const canvases: ReturnType<typeof rasterCanvas>[] = [];
    const highlightSets: (ReadonlySet<string> | undefined)[] = [];
    vi.stubGlobal("document", {
      createElement: () => {
        const rendered = rasterCanvas(240, 182);
        canvases.push(rendered);
        return rendered.canvas;
      },
    });
    try {
      const pdf = await exportInstructionPDF(doc, doc.instructions!, { highlight: true }, async (document, signal) => {
        const renderer = await createSoftwareInstructionRenderer(document, signal, { width: 240, height: 182 });
        return {
          image(visible, step, highlightIds) {
            highlightSets.push(highlightIds);
            return renderer.image(visible, step, highlightIds);
          },
          dispose: () => renderer.dispose(),
        };
      },
      );
      const output = Buffer.from(pdf).toString("latin1");
      const glass = packageData.files.find(file => file.path === "parts/2494.dat")!;
      expect(glass.content).toMatch(/^0 !LDRAW_ORG Part(?: UPDATE[^\r\n]*)?$/m);
      expect(glass.content).toContain("0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt");
      expect(decode(pdf.slice(0, 8))).toContain("%PDF-1.");
      expect(output).toContain("/Subtype /Image");
      expect(Number(output.match(/\/Count\s+(\d+)/)?.[1])).toBeGreaterThanOrEqual(4);
      expect(canvases.length).toBeGreaterThanOrEqual(2);
      expect(canvases[0].filledTriangles).toBeGreaterThan(0);
      expect(canvases[0].triangleAlphas).toContain(128 / 255);
      expect(canvases[0].pixels.some((value, index) => index % 4 !== 3 && value < 250)).toBe(true);
      expect(highlightSets).toEqual([undefined, new Set([glassId]), undefined]);
    } finally { vi.unstubAllGlobals(); }
  });

  it("renders the final repeated touch rotation without changing PDF zoom or target", async () => {
    const doc = fixture();
    const camera = {
      theta: DEFAULT_INSTRUCTION_THETA, phi: DEFAULT_INSTRUCTION_PHI,
      distance: 12.5, target: [1, 2, 3] as [number, number, number],
      referenceDistance: 17, referenceTarget: [0, 0, 0] as [number, number, number],
    };
    let rotation: [number, number, number] | undefined;
    let finalTheta = DEFAULT_INSTRUCTION_THETA, finalPhi = DEFAULT_INSTRUCTION_PHI;
    let expectedView: PerspectiveCamera | undefined;
    const pose = (theta: number, phi: number, pivot?: [number, number, number]) => {
      const view = new PerspectiveCamera(), target = new Vector3();
      view.position.set(Math.sin(phi) * Math.sin(theta), Math.cos(phi), Math.sin(phi) * Math.cos(theta));
      view.lookAt(target);
      applyInstructionCameraRotation(view, target, pivot);
      return view;
    };
    for (let gesture = 0; gesture < 160; gesture++) {
      finalTheta = DEFAULT_INSTRUCTION_THETA + 0.08;
      finalPhi = gesture % 2 === 0 ? 0.25 : 1.42;
      expectedView = pose(finalTheta, finalPhi, rotation);
      rotation = instructionRotationFromCameraPose(finalTheta, finalPhi, rotation);
    }
    doc.instructions!.steps[0] = {
      ...doc.instructions!.steps[0], rotation, camera: structuredClone(camera),
    };
    const renderedSteps: NonNullable<typeof doc.instructions>["steps"] = [];
    const png = `data:image/png;base64,${readFileSync(new URL("../../../public/icons/brickbuilder-512.png", import.meta.url)).toString("base64")}`;
    await exportInstructionPDF(doc, doc.instructions!, {}, async () => ({
      image: (_visible, step) => { renderedSteps.push(structuredClone(step)); return png; },
      dispose: vi.fn(),
    }));

    const renderedStep = renderedSteps[0];
    expect(renderedStep?.rotation).toEqual(rotation);
    expect(renderedStep?.camera).toEqual(camera);
    const renderedView = pose(DEFAULT_INSTRUCTION_THETA, DEFAULT_INSTRUCTION_PHI, renderedStep?.rotation);
    expect(renderedView.quaternion.angleTo(expectedView!.quaternion)).toBeLessThan(0.00001);

    const pdfCamera = new OrthographicCamera(-5, 5, 4, -4, 0.01, 1000);
    applyPdfStepCamera(pdfCamera, 5, renderedStep?.camera);
    expect(pdfCamera.zoom).toBeCloseTo(camera.referenceDistance / camera.distance);
    const target = new Vector3(...camera.target)
      .sub(new Vector3(...camera.referenceTarget))
      .multiplyScalar((5 * 4) / camera.referenceDistance);
    const towardTarget = target.clone().sub(pdfCamera.position).normalize();
    expect(pdfCamera.position.distanceTo(target)).toBeCloseTo(5 * 4);
    expect(pdfCamera.getWorldDirection(new Vector3()).dot(towardTarget)).toBeCloseTo(1);
  });

  it("cancels PDF generation without saving partial output and releases rendering resources", async () => {
    const doc = fixture(), controller = new AbortController(), dispose = vi.fn();
    await expect(exportInstructionPDF(doc, doc.instructions!, { signal: controller.signal }, async () => ({
      image: () => { controller.abort(); throw new DOMException("Aborted", "AbortError"); }, dispose,
    }))).rejects.toThrow();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("cancels fallback PDF rendering during geometry collection and releases its canvas", async () => {
    const source = Array.from({ length: 13 }, (_, index) => line("3004", index * 40)).join("\n");
    const doc = fixture(source), controller = new AbortController();
    for (const part of doc.imported!.instances) part.part.status = "resolved";
    doc.imported!.resources["parts/3004.dat"] = {
      path: "parts/3004.dat", sourceUrl: "https://example.invalid/synthetic", author: "Test", license: "CC0-1.0",
      content: "0 Synthetic PDF test triangle\n3 16 0 0 0 20 0 0 0 20 0\n",
    };
    const context = {
      fillStyle: "", globalAlpha: 1, fillRect: vi.fn(), beginPath: vi.fn(),
      moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(), fill: vi.fn(),
    };
    const canvas = { width: 0, height: 0, getContext: () => context, toDataURL: () => "data:image/jpeg;base64,test" };
    let geometryCollected = false;
    vi.stubGlobal("document", { createElement: () => canvas });
    vi.stubGlobal("setTimeout", (callback: () => void) => {
      geometryCollected = true;
      controller.abort();
      queueMicrotask(callback);
      return 0;
    });
    try {
      await expect(exportInstructionPDF(doc, doc.instructions!, { signal: controller.signal }, (document, signal) =>
        createSoftwareInstructionRenderer(document, signal),
      )).rejects.toThrow();
      expect(geometryCollected).toBe(true);
      expect(canvas.width).toBe(1);
      expect(canvas.height).toBe(1);
    } finally { vi.unstubAllGlobals(); }
  });

  it("rejects oversized PDF fallback diagrams clearly and releases the canvas", async () => {
    const doc = fixture("1 4 0 0 0 1 0 0 0 1 0 0 0 1 oversized.dat\n");
    const part = doc.imported!.instances[0];
    part.part.status = "resolved";
    const triangle = "3 16 0 0 0 20 0 0 0 20 0";
    const quad = "4 16 0 0 0 20 0 0 20 20 0 0 20 0";
    doc.imported!.resources["parts/oversized.dat"] = {
      path: "parts/oversized.dat", sourceUrl: "https://example.invalid/oversized", author: "Test", license: "CC0-1.0",
      content: `${Array.from({ length: 60_000 }, () => quad).join("\n")}\n${triangle}`,
    };
    const context = {
      fillStyle: "", globalAlpha: 1, fillRect: vi.fn(), beginPath: vi.fn(),
      moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(), fill: vi.fn(),
    };
    const canvas = { width: 0, height: 0, getContext: () => context, toDataURL: () => "data:image/jpeg;base64,test" };
    vi.stubGlobal("document", { createElement: () => canvas });
    try {
      await expect(exportInstructionPDF(doc, doc.instructions!, {}, (document, signal) =>
        createSoftwareInstructionRenderer(document, signal),
      )).rejects.toThrow("PDF: WebGL ist nicht verfügbar und dieses Modell ist für die vollständige Software-Abbildung zu groß.");
      expect(canvas.width).toBe(1);
      expect(canvas.height).toBe(1);
    } finally { vi.unstubAllGlobals(); }
  });

  it("renders the complete visible source triangle in the software PDF fallback", async () => {
    const doc = fixture(), part = doc.imported!.instances[0];
    part.part.status = "resolved";
    doc.imported!.resources["parts/3004.dat"] = {
      path: "parts/3004.dat", sourceUrl: "https://example.invalid/synthetic", author: "Test", license: "CC0-1.0",
      content: "0 Synthetic PDF test triangle\n3 16 0 0 0 20 0 0 0 20 0\n",
    };
    const fill = vi.fn(), context = {
      fillStyle: "", globalAlpha: 1, fillRect: vi.fn(), beginPath: vi.fn(),
      moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(), fill, stroke: vi.fn(),
    };
    const canvas = { width: 0, height: 0, getContext: () => context, toDataURL: () => "data:image/jpeg;base64,test" };
    vi.stubGlobal("document", { createElement: () => canvas });
    try {
      const renderer = await createSoftwareInstructionRenderer(doc);
      renderer.image(new Set([part.id]), doc.instructions!.steps[0]);
      expect(fill).toHaveBeenCalledOnce();
      fill.mockClear();
      renderer.image(new Set(), doc.instructions!.steps[0]);
      expect(fill).not.toHaveBeenCalled();
      renderer.dispose(); expect(canvas.width).toBe(1);
    } finally { vi.unstubAllGlobals(); }
  });
});

afterEach(async () => { await builderDatabase.delete(); });
