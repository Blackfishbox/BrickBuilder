import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { translate, type Locale } from "../i18n/messages";

interface PdfExportPlugin {
  resumeVersion(): Promise<{ version: string; build: string }>;
  saveDocument(options: { uri: string; filename: string; mime: string }): Promise<{ saved: boolean }>;
  yieldExecution(): Promise<void>;
  start(options: { jobId: string; title: string; text: string; channel: string; cancel: string }): Promise<void>;
  openBatteryOptimizationSettings(): Promise<void>;
  update(options: { jobId: string; done: number; total: number; text: string }): Promise<void>;
  stop(options: { jobId: string; success: boolean; title: string; text: string; readyChannel: string }): Promise<void>;
  waitForForeground(options: { jobId: string }): Promise<void>;
  cancelWait(options: { jobId: string }): Promise<void>;
  addListener(event: "stopped", listener: (event: { jobId: string; reason: string }) => void): Promise<PluginListenerHandle>;
}
const native = registerPlugin<PdfExportPlugin>("PdfExport");
let active = false;
let rendering = false;

export const pdfResumeVersion = () => native.resumeVersion();

export async function savePdfDocument(options: { uri: string; filename: string; mime: string }): Promise<boolean> {
  return (await native.saveDocument(options)).saved === true;
}

/** Open Android's user-controlled exemption list; no special exemption permission is requested. */
export async function openBatteryOptimizationSettings(): Promise<void> {
  if (Capacitor.getPlatform() === "android") await native.openBatteryOptimizationSettings();
}

/** Hidden WebView timers can be throttled even while a foreground service runs. */
export async function yieldInstructionExecution(): Promise<void> {
  if (rendering) await native.yieldExecution();
  else await new Promise<void>(resolve => setTimeout(resolve, 0));
}

export const yieldPdfExecution = yieldInstructionExecution;

type JobProgress = (done: number, total: number, text?: string) => void;

export function withStepGeneration<T>(locale: Locale, signal: AbortSignal,
  operation: (signal: AbortSignal, progress: JobProgress) => Promise<T>,
): Promise<T> {
  return withBackgroundJob(locale, signal, () => {}, operation, true);
}

/** Protect rendering AND the cache-file write; sharing must wait until the activity resumes. */
export async function withPdfBackgroundExport<T>(
  locale: Locale, signal: AbortSignal, onProgress: (done: number, total: number) => void,
  operation: (signal: AbortSignal, progress: (done: number, total: number) => void) => Promise<T>,
): Promise<T> {
  return withBackgroundJob(locale, signal, onProgress, operation, false);
}

async function withBackgroundJob<T>(locale: Locale, signal: AbortSignal, onProgress: JobProgress,
  operation: (signal: AbortSignal, progress: JobProgress) => Promise<T>, steps: boolean,
): Promise<T> {
  signal.throwIfAborted();
  if (Capacitor.getPlatform() !== "android") return operation(signal, onProgress);
  if (active && steps) return operation(signal, onProgress);
  if (active) throw new Error(translate(locale, "instruction.background.busy"));
  active = true;
  const jobId = crypto.randomUUID(), controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  let listener: PluginListenerHandle | undefined, started = false, success = false, stopped = false;
  let lastUpdate = -Infinity;
  try {
    try {
      listener = await native.addListener("stopped", event => {
        if (event.jobId === jobId) controller.abort(new Error(translate(locale,
          steps ? "instruction.generation.stopped" : "instruction.background.stopped")));
      });
      controller.signal.throwIfAborted();
      await native.start({
        jobId, title: translate(locale, steps ? "instruction.generation.title" : "instruction.background.title"),
        text: translate(locale, steps ? "instruction.generation.working" : "instruction.background.working"),
        channel: translate(locale, steps ? "instruction.generation.channel" : "instruction.background.channel"),
        cancel: translate(locale, steps ? "instruction.generation.cancel" : "instruction.background.cancel"),
      });
      started = true;
      rendering = true;
    } catch (error) {
      controller.signal.throwIfAborted();
      if (steps) {
        console.warn("Background generation unavailable; continuing in foreground", error);
        return await operation(signal, onProgress);
      }
      throw new Error(translate(locale, "instruction.background.unavailable"));
    }
    controller.signal.throwIfAborted();
    const result = await operation(controller.signal, (done, total, text) => {
      onProgress(done, total);
      const now = performance.now();
      if (now - lastUpdate < 1000 && done < total) return;
      lastUpdate = now;
      void native.update({
        jobId, done, total, text: text ?? translate(locale, "instruction.exporting", { done, total }),
      }).catch(error => console.warn("Instruction notification update failed", error));
    });
    controller.signal.throwIfAborted();
    success = true;
    rendering = false;
    await native.stop({
      jobId, success, title: translate(locale, steps ? "instruction.generation.readyTitle" : "instruction.background.readyTitle"),
      text: translate(locale, steps ? "instruction.generation.ready" : "instruction.background.ready"),
      readyChannel: translate(locale, steps ? "instruction.generation.readyChannel" : "instruction.background.readyChannel"),
    });
    stopped = true;
    if (steps) return result;
    // The file already exists. Do not hold a wake lock while waiting for sharing.
    const cancelWait = () => { void native.cancelWait({ jobId }).catch(console.warn); };
    controller.signal.addEventListener("abort", cancelWait, { once: true });
    try {
      controller.signal.throwIfAborted();
      await native.waitForForeground({ jobId });
      controller.signal.throwIfAborted();
    } finally { controller.signal.removeEventListener("abort", cancelWait); }
    return result;
  } finally {
    rendering = false;
    if (started && !stopped) {
      try { await native.stop({ jobId, success: false, title: "", text: "", readyChannel: "" }); }
      catch (error) { console.error("Instruction background service cleanup failed", error); }
    }
    signal.removeEventListener("abort", abort);
    try { await listener?.remove(); } finally { active = false; }
  }
}
