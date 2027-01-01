export interface ExportOptions { highlight: boolean; fadePreviousParts: boolean; showBranding: boolean }

const storageKey = (projectId: string) => `brickbuilder:instruction-options:${projectId}`;

export function readExportOptions(projectId: string): ExportOptions {
  let stored: Partial<ExportOptions> | null = null;
  try { stored = JSON.parse(localStorage.getItem(storageKey(projectId)) ?? "null"); }
  catch { /* Unavailable or damaged storage falls back to the defaults. */ }
  return {
    highlight: stored?.highlight === true,
    fadePreviousParts: stored?.fadePreviousParts === true,
    showBranding: stored?.showBranding !== false,
  };
}

export function writeExportOptions(projectId: string, options: ExportOptions): void {
  try { localStorage.setItem(storageKey(projectId), JSON.stringify(options)); }
  catch { /* The switches still work for this session. */ }
}
