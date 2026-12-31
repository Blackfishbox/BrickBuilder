import type { LibraryFile, PackagePayload, PartMappingResult } from "../parts/types";
import type { Allocation } from "../inventory/types";
import type { FlexSpec } from "../flex/types";

/** Uploaded geometry is project-local, never a licensed reusable catalog asset. */
export interface ProjectGeometryFile extends Omit<LibraryFile, "license"> {
  license: "Project-source";
  sourceArchivePath: string;
}
export type ModelGeometryFile = LibraryFile | ProjectGeometryFile;
/** Row-major affine 3x4 in original LDraw units, including reflection/shear. */
export type Affine = [number, number, number, number, number, number, number, number, number, number, number, number];
export interface ImportIssue {
  code: string;
  message: string;
  reference?: string;
  fallbackReference?: string;
  partReferences?: string[];
  candidateIds?: number[];
  count?: number;
}
export interface ResolvedColor {
  catalog?: { version: string; status: "confirmed" | "ambiguous" | "unknown"; rebrickableIds: string[]; brickLinkIds: number[]; sources?: string[] };
  ldrawCode: string;
  name: string;
  hex: string;
  alpha: number;
  brickLinkId?: number;
  brickLinkName?: string;
  studioId?: string;
  source: string;
}
export interface ImportedInstance {
  allocation?: Allocation;
  id: string;
  reference: string;
  colorCode: string;
  matrix: Affine;
  sourcePath: string[];
  /** Zero-based reference-line indices from root to leaf; distinguishes repeated submodels. */
  sourceOccurrence?: number[];
  /** User-applied free tilt relative to the source transform. */
  rotationY?: number;
  tiltX?: number;
  tiltZ?: number;
  /** Absolute XYZ Euler values last set in the controls; avoids Euler ambiguity at gimbal lock. */
  controlRotation?: [number, number, number];
  /** Original source transform used to apply yaw and tilt without accumulated drift. */
  rotationBaseMatrix?: Affine;
  /** Explicit local Shadow Library connection location used as a yaw pivot, in LDU. */
  rotationPivot?: [number, number, number];
  /** Original basis used to edit the user-applied tilt without accumulating drift. */
  tiltBaseMatrix?: Affine;
  /** Parametric bendable hose/rope/axle definition when created with the Flex tool. */
  flex?: FlexSpec;
  part: { ldrawId: string; studioId?: string; brickLinkId?: string; name?: string; mapping?: PartMappingResult; status: "resolved" | "missing" };
  color?: ResolvedColor;
}
export interface ImportedModel {
  version: 1;
  /** Effective instances were edited; original source/archive remain untouched. */
  edited?: boolean;
  format: "io" | "ldr" | "mpd";
  sourceName: string;
  /** Exact original upload, not a publicly shipped fixture. */
  /** Compact for large uploads; legacy JSON projects may still contain number arrays. */
  originalBytes: number[] | Uint8Array;
  sourceText: string;
  root: string;
  sections: Record<string, string[]>;
  instances: ImportedInstance[];
  issues: ImportIssue[];
  resources: Record<string, ModelGeometryFile>;
  /** Runtime-selected, shape-only alternatives; source references remain unchanged. */
  geometryFallbacks?: Record<string, string>;
  /** Library-to-Studio part frames in LDU, by normalized reference. Undefined
   * until the origins of an IO model's parts have been compared. */
  geometryFrames?: Record<string, Affine>;
  legalDocuments: PackagePayload["legalDocuments"];
  retrievalSnapshots?: RetrievalSnapshot[];
}

export interface RetrievalSnapshot {
  version: 1;
  id: string;
  createdAt: string;
  roots: string[];
  graph: Record<string, string[]>;
  files: LibraryFile[];
  legalDocuments: PackagePayload["legalDocuments"];
}
