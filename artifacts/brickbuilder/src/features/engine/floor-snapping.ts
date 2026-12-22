/** Align the footprint edge, not a part's possibly half-stud-centred origin.
 * LDraw moulding clearances must not turn a nominal half-stud offset into drift.
 */
export function snapFloorCoordinate(value: number, minimum: number, origin: number): number {
  if (![value, minimum, origin].every(Number.isFinite)) return Math.round(value);
  const edgeOffset = Math.round((minimum - origin) * 2) / 2;
  return Math.round(value + edgeOffset) - edgeOffset;
}
