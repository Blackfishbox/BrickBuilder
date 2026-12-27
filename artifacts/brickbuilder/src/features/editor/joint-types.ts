import { z } from "zod";

export const JOINT_KINDS = ["hinge", "clip", "pin", "axle", "ball", "stud"] as const;
export type JointKind = (typeof JOINT_KINDS)[number];

const finite = z.number().finite();
/** A joint the user turned or limited; saved with the project. */
export const jointSettingSchema = z.object({
  kind: z.enum(JOINT_KINDS),
  /** The angle is the rotation of `first` relative to `second`. */
  first: z.string(),
  second: z.string(),
  /** Pivot and axis in the local frame of `second`, so they follow the model. */
  point: z.tuple([finite, finite, finite]),
  axis: z.tuple([finite, finite, finite]),
  /** Pose of `first` in the frame of `second` at 0 degrees. */
  zero: z.array(finite).length(16),
  min: finite.min(-180).max(180),
  max: finite.min(-180).max(180),
  /** Parts that move together with `first`. */
  side: z.array(z.string()).max(20000),
});
export type JointSetting = z.infer<typeof jointSettingSchema>;
