/** Canonical part observer, shared by thumbnails and physical inventory sizing. */
export const PART_PREVIEW_DIRECTION = [1.4, 1.05, 1.6] as const;

/** Print part cards share one LDraw-scale camera so small parts stay physically smaller. */
export const PRINT_PART_REFERENCE_VIEW_HEIGHT_LDU = 80;
export const PRINT_PART_REFERENCE_VIEW_HEIGHT_LOCAL = PRINT_PART_REFERENCE_VIEW_HEIGHT_LDU / 20;
