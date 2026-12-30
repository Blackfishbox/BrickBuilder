import { collisionFixture, hollowCup, identity, solidBox } from "./stacking-fixtures";

// Public CC0 geometry: a disconnected sheet must not erase the closed material
// component, nor become a solid just because it shares the same part reference.
const appendage = "3 16 100 0 0 120 0 0 100 20 0";
export const containmentCases = [
  "contained", "coincident", "both-open", "late-component", "cavity", "cup-wall",
  "nested-shells", "open-only", "face-contact", "nominal-sliver",
  "allowance-sliver", "beyond-allowance", "beyond-slack",
] as const;
export type ContainmentCase = typeof containmentCases[number];
export function containmentFixture(kind: ContainmentCase) {
  const cube = solidBox([-.2, -1.2, -.2], [.2, -.8, .2]);
  const large = solidBox([-2, -3, -2], [2, 0, 2]);
  let container = large, insert = cube;
  if (kind === "coincident") container = cube;
  if (kind === "both-open") insert += `\n${appendage}`;
  if (kind === "late-component") container = [
    ...Array.from({ length: 12 }, (_, i) => solidBox([10 + i * 2, -2, -1], [11 + i * 2, 0, 1])),
    large,
  ].join("\n");
  if (kind === "cavity" || kind === "cup-wall") container = hollowCup();
  if (kind === "cup-wall") insert = solidBox([1.3, -1.2, -.2], [1.7, -.8, .2]);
  if (kind === "nested-shells") container += `\n${solidBox([-1, -2, -1], [1, -.5, 1])}`;
  if (kind === "face-contact" || kind === "nominal-sliver") {
    insert = solidBox([2 - (kind === "nominal-sliver" ? .001 : 0), -1.2, -.2], [2.4, -.8, .2]);
  }
  // Overlaps of 0.24, 0.6 and 2 LDU between two parts whose shells are both open.
  const depth = { "allowance-sliver": .012, "beyond-allowance": .03, "beyond-slack": .1 }[kind as string];
  if (depth) {
    insert = `${solidBox([2 - depth, -1.2, -.2], [2.4, -.8, .2])}\n${appendage.replaceAll("100", "300").replaceAll("120", "320")}`;
  }
  const model = collisionFixture({
    "compound.dat": kind === "open-only" ? "3 16 -40 -60 0 40 -60 0 0 20 0" : `${container}\n${appendage}`,
    "insert.dat": insert,
  }, ["compound.dat", "insert.dat"]);
  model.instances = model.instances.map(instance => ({ ...instance, matrix: [...identity] }));
  return model;
}
export function containmentExpected(kind: ContainmentCase) {
  if (["contained", "coincident", "both-open", "late-component", "cup-wall", "beyond-allowance", "beyond-slack"].includes(kind)) return "overlap";
  if (["cavity", "face-contact", "nominal-sliver", "allowance-sliver"].includes(kind)) return "clear";
  return "unknown";
}
/** What the model check reports: overlap within the building slack is contact. */
export function containmentReported(kind: ContainmentCase) {
  return kind === "beyond-allowance" ? "clear" : containmentExpected(kind);
}
