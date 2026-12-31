import { z } from "zod";
import { jointSettingSchema } from "../editor/joint-types";

export const instructionCalloutSchema = z.object({
  id: z.string().min(1).max(512),
  title: z.string().min(1).max(160),
  occurrence: z.array(z.number().int().nonnegative()).min(1).max(48),
});

/** A captured angle belongs to a specific pair of placed instances, not a catalog part number. */
export const instructionJointPoseSchema = z.object({
  joint: jointSettingSchema,
  angle: z.number().finite().min(-180).max(180),
});

export const instructionStepSchema = z.object({
  id: z.string().min(1).max(160),
  title: z.string().max(160),
  notes: z.string().max(2000),
  partIds: z.array(z.string().min(1).max(160)).max(10000),
  insertionWarningPartIds: z.array(z.string().min(1).max(160)).max(10000).optional(),
  /** Set while a subassembly is built separately; only its parts are shown. */
  assemblyPartIds: z.array(z.string().min(1).max(160)).max(10000).optional(),
  /** The finished subassembly that this step attaches to the model. */
  mountPartIds: z.array(z.string().min(1).max(160)).max(10000).optional(),
  callouts: z.array(instructionCalloutSchema).max(100).optional(),
  jointPoses: z.array(instructionJointPoseSchema).max(40).optional(),
  rotation: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
  studioViewRotation: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
  camera: z.object({
    theta: z.number().finite(),
    phi: z.number().finite(),
    distance: z.number().positive().finite(),
    target: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
    referenceDistance: z.number().positive().finite(),
    referenceTarget: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
  }).optional(),
  studioCameraScale: z.number().positive().finite().max(100_000).optional(),
  studioCameraTarget: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
  sourceIndex: z.number().int().nonnegative().optional(),
  sourceAssembly: z.array(z.number().int().nonnegative()).max(48).optional(),
});

/** Longest stored review notice. */
export const MAX_WARNING_LENGTH = 1000;

export const instructionPlanSchema = z.object({
  version: z.literal(1),
  edited: z.boolean(),
  source: z.enum(["ldraw", "studio", "manual"]),
  steps: z.array(instructionStepSchema).min(1).max(10000),
  warnings: z.array(z.string().max(MAX_WARNING_LENGTH)).max(100),
  studioLayout: z.object({
    sourceXml: z.string().max(8 * 1024 * 1024),
    edits: z.array(z.object({
      nodeId: z.number().int().nonnegative(),
      attribute: z.string().min(1).max(80),
      value: z.string().max(200),
    })).max(10000),
  }).optional(),
});

export type InstructionStep = z.infer<typeof instructionStepSchema>;
export type InstructionCamera = NonNullable<InstructionStep["camera"]>;
export type InstructionCallout = z.infer<typeof instructionCalloutSchema>;
export type InstructionJointPose = z.infer<typeof instructionJointPoseSchema>;
export type InstructionPlan = z.infer<typeof instructionPlanSchema>;
export type StudioLayout = NonNullable<InstructionPlan["studioLayout"]>;
