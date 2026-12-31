import type { BuilderDocument } from "@/features/editor/model";
import { groupViews, type GroupView } from "@/features/editor/groups";
import type { InstructionPlan } from "@/features/instructions/types";
import { IDENTITY, multiply, parseLDraw, referenceLine } from "../ldraw/parser";
import { exportLDR } from "../ldraw/export";
import type { Affine } from "../types";
import { INSTRUCTION_ROOT, occurrenceKey } from "./instruction-partition";
import { lineFor } from "./structure";
import { FILE_LINE } from "../ldraw/headers";

const isReference = (line: string) => /^\s*1\s/.test(line);
const isSurface = (line: string) => /^\s*[2-5]\s/.test(line);
const INVERT = "0 BFC INVERTNEXT";

/**
 * What the source hierarchy contributes besides part positions: mirrored (BFC
 * inverted) occurrences and inline surfaces, both placed in world coordinates.
 */
function sourceExtras(document: BuilderDocument, reserved: Set<string>) {
  const inverted = new Set<string>(), sections = new Map<string, string[]>();
  const surfaces: string[] = [], comments: string[] = [];
  let preamble = "";
  const model = document.imported;
  if (!model) return { inverted, sections, surfaces, comments, preamble };
  const source = parseLDraw(model.sourceText);
  const surviving = new Set<string>();
  for (const part of model.instances) {
    const path = part.sourceOccurrence ?? [];
    for (let depth = 0; depth <= path.length; depth++) surviving.add(occurrenceKey(path.slice(0, depth)));
  }
  const names = new Map<string, string>();
  function geometrySection(name: string): string {
    const known = names.get(name);
    if (known) return known;
    const lines = source.sections[name].filter(line => !isReference(line) && !/^0\s+(NOFILE|STEP|ROTSTEP)\b/i.test(line));
    let target = name;
    if (source.sections[name].some(isReference)) {
      let serial = 0;
      do { target = `${name.replace(/\.[a-z]+$/i, "")}-surfaces${serial++ || ""}.dat`; } while (reserved.has(target));
      // A BFC command for a reference line has no target left in this section.
      for (let index = lines.length - 1; index >= 0; index--) {
        if (/^0\s+BFC\s+INVERTNEXT/i.test(lines[index])) lines.splice(index, 1);
      }
    }
    reserved.add(target);
    names.set(name, target);
    sections.set(target, lines);
    return target;
  }
  function visit(name: string, path: number[], world: Affine, color: string, invert: boolean): boolean {
    const lines = source.sections[name];
    let pending = false, parts = false, alive = false;
    for (const [index, line] of lines.entries()) {
      if (/^\s*0\s+BFC\s+INVERTNEXT\s*$/i.test(line)) { pending = true; continue; }
      if (isSurface(line)) pending = false;
      if (!isReference(line)) continue;
      const reference = referenceLine(line), target = reference.reference.toLowerCase();
      const occurrence = [...path, index], flip = invert !== pending;
      pending = false;
      if (Object.hasOwn(source.sections, target)) {
        if (visit(target, occurrence, multiply(world, reference.matrix),
          reference.color === "16" ? color : reference.color, flip)) {
          parts = true;
          alive ||= surviving.has(occurrenceKey(occurrence));
        }
      } else {
        parts = true;
        if (flip) inverted.add(occurrenceKey(occurrence));
        alive ||= surviving.has(occurrenceKey(occurrence));
      }
    }
    // Deleted assemblies take their surfaces with them; pure geometry stays.
    if (lines.some(isSurface) && (!parts || alive || !path.length)) {
      if (invert) surfaces.push(INVERT);
      surfaces.push(lineFor({ colorCode: color, matrix: world, reference: geometrySection(name) }));
    }
    return parts;
  }
  visit(source.root, [], IDENTITY, "16", false);
  for (const [name, lines] of Object.entries(source.sections)) {
    if (name !== source.root && /\.dat$/i.test(name)) continue;
    // Keep authorship, licenses and other comments of the replaced assemblies.
    for (const line of lines) {
      if (/^\s*0\s/.test(line) && !/^\s*0\s+(NOFILE|STEP|ROTSTEP|BFC|!BRICKBUILDER)\b/i.test(line) &&
        !comments.includes(line)) comments.push(line);
    }
  }
  const text = model.sourceText.replace(/^\uFEFF/, "").split(/\r?\n/);
  const first = text.findIndex(line => FILE_LINE.test(line));
  if (first > 0) preamble = text.slice(0, first).join("\r\n") + "\r\n";
  return { inverted, sections, surfaces, comments, preamble };
}

/** Writes the groups of the project as named submodels, with parts at their current positions. */
export function groupedMPD(document: BuilderDocument, instructions?: InstructionPlan): string {
  const views = groupViews(document);
  const reserved = new Set<string>(["main.ldr"]);
  if (document.imported) {
    for (const part of document.imported.instances) reserved.add(part.reference.toLowerCase());
    for (const name of Object.keys(parseLDraw(document.imported.sourceText).sections)) {
      if (/\.dat$/i.test(name)) reserved.add(name);
    }
  }
  const extras = sourceExtras(document, reserved);

  const partLines = new Map<string, string[]>();
  for (const part of document.imported?.instances ?? []) {
    const flip = part.sourceOccurrence && extras.inverted.has(occurrenceKey(part.sourceOccurrence));
    partLines.set(part.id, [...(flip ? [INVERT] : []), lineFor(part)]);
  }
  for (const brick of document.bricks) {
    const text = new TextDecoder().decode(exportLDR({ ...document, imported: undefined, bricks: [brick] }));
    partLines.set(brick.id, text.split(/\r?\n/).filter(isReference));
  }

  const direct = new Map<string, string[]>();
  const grouped = new Set<string>();
  for (const view of views) {
    const nested = new Set(views.filter(child => child.parentId === view.id).flatMap(child => child.partIds));
    const own = view.partIds.filter(id => !nested.has(id) && !grouped.has(id));
    own.forEach(id => grouped.add(id));
    direct.set(view.id, own);
  }
  const loose = [...partLines.keys()].filter(id => !grouped.has(id));

  const output = new Map<string, string[]>();
  const variants = new Map<string, Map<string, string>>();
  function sectionName(view: GroupView, lines: string[]): string {
    const signature = JSON.stringify(lines);
    const known = variants.get(view.id) ?? new Map<string, string>();
    variants.set(view.id, known);
    const reused = known.get(signature);
    if (reused) return reused;
    const base = view.name.replace(/[\u0000-\u001f\\/:]+/g, " ").replace(/\.\.+/g, ".")
      .replace(/\.(ldr|mpd|io|dat)$/i, "").replace(/\s+/g, " ").trim().slice(0, 200) || "Submodel";
    let name = `${base}.ldr`;
    for (let index = 2; reserved.has(name.toLowerCase()); index++) name = `${base} (${index}).ldr`;
    reserved.add(name.toLowerCase());
    known.set(signature, name);
    output.set(name, lines);
    return name;
  }
  const reference = (name: string) => lineFor({ colorCode: "16", matrix: IDENTITY, reference: name });
  /** Lines of one level, restricted to the given parts (an instruction step). */
  function level(parentId: string | null, own: readonly string[], include: (id: string) => boolean): string[] {
    const lines = own.filter(include).flatMap(id => partLines.get(id) ?? []);
    for (const view of views) {
      if (view.parentId !== parentId) continue;
      const content = level(view.id, direct.get(view.id)!, include);
      if (content.length) lines.push(reference(sectionName(view, content)));
    }
    return lines;
  }

  let root: string[];
  if (instructions) {
    root = [INSTRUCTION_ROOT, ...extras.comments];
    for (const [index, step] of instructions.steps.entries()) {
      const ids = new Set(step.partIds);
      root.push(`0 !BRICKBUILDER TITLE ${JSON.stringify(step.title)}`,
        `0 !BRICKBUILDER NOTE ${JSON.stringify(step.notes)}`,
        "0 BFC NOCERTIFY", "0 BFC CLIP CCW",
        ...(index === 0 ? extras.surfaces : []),
        ...level(null, loose, id => ids.has(id)),
        step.rotation ? `0 ROTSTEP ${step.rotation.join(" ")} ABS` : "0 STEP");
    }
  } else root = [...extras.comments, ...extras.surfaces, ...level(null, loose, () => true)];

  const sections: [string, string[]][] = [["main.ldr", root], ...output, ...extras.sections];
  if (sections.length > 1024) throw new Error(`Export: ${sections.length} Abschnitte durch Einzeländerungen (Grenze: 1.024). Bitte JSON-Projektsicherung verwenden.`);
  const text = extras.preamble +
    sections.map(([name, lines]) => `0 FILE ${name}\r\n${lines.join("\r\n")}\r\n0 NOFILE\r\n`).join("");
  if (text.length > 16 * 1024 * 1024) throw new Error("Export: MPD überschreitet 16 MiB. Bitte JSON-Projektsicherung verwenden.");
  return text;
}
