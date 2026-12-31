import type { ImportedModel } from "../formats/types";
import { poseExaminer, type PoseRunner, type PoseTask, type PoseVerdict } from "./collision-poses";
import { stabilizeCollisionSources } from "./collision-sources";

/** Starting helpers only pays off for this many poses. */
export const MIN_SHARED_POSES = 120;
/** Enough queued work to bridge a message round trip, few enough to stay balanced. */
const QUEUED = 3, LOOKAHEAD = 64;

type ToHelper = { model: ImportedModel } | { id: number; task: PoseTask };
type FromHelper = { id: number; verdict?: PoseVerdict; error?: { name: string; message: string } };

interface Device {
  hardwareConcurrency?: number;
  /** In GB; not reported by every browser. */
  deviceMemory?: number;
  userAgent?: string;
}
/** Every helper prepares its own geometry and needs several hundred megabytes.
 * Phones, tablets and devices with little or unknown memory check the model in
 * a single thread instead: slower, but never at the risk of a crash. */
export function helperCount(device: Device = typeof navigator === "undefined" ? {} : navigator as Device): number {
  const { hardwareConcurrency = 1, deviceMemory = 0, userAgent = "" } = device;
  if (/Android|iPhone|iPad|Mobile/i.test(userAgent)) return 0;
  return hardwareConcurrency >= 4 && deviceMemory >= 8 ? 2 : 0;
}

/** The part of a helper thread that examines poses sent by the project's worker. */
export function serveHelper(port: MessagePort) {
  let model: ImportedModel | undefined, examine: ReturnType<typeof poseExaminer> | undefined;
  port.onmessage = ({ data }: MessageEvent<ToHelper>) => {
    if ("model" in data) {
      stabilizeCollisionSources(model, data.model);
      model = data.model; examine = undefined;
      return;
    }
    let reply: FromHelper;
    try { reply = { id: data.id, verdict: (examine ??= poseExaminer(model!))(data.task) }; }
    catch (error) {
      reply = { id: data.id, error: error instanceof Error
        ? { name: error.name, message: error.message } : { name: "Error", message: String(error) } };
    }
    port.postMessage(reply);
  };
}

interface Run {
  waiting: number[];
  tasks: PoseTask[];
  report: (task: number, verdict: PoseVerdict) => void;
  left: number;
  finish: (error?: Error) => void;
}
interface Helper {
  port: MessagePort;
  sent: Map<number, { run: Run; task: number }>;
  /** Parts whose geometry this helper has already prepared. */
  prepared: Set<string>;
  resources?: ImportedModel["resources"];
  fallbacks?: string;
}

/** Distributes poses over helper threads. */
export class PoseHelpers {
  private helpers: (Helper | undefined)[];
  private active: Run | undefined;
  private sequence = 0;
  constructor(ports: MessagePort[]) {
    this.helpers = ports.map(port => {
      const helper: Helper = { port, sent: new Map(), prepared: new Set() };
      port.onmessage = ({ data }: MessageEvent<FromHelper>) => this.receive(helper, data);
      return helper;
    });
  }
  /** Hand the work of a failed helper to the others. */
  lose(position: number) {
    const helper = this.helpers[position];
    if (!helper) return;
    this.helpers[position] = undefined;
    for (const { run, task } of helper.sent.values()) if (run === this.active) run.waiting.unshift(task);
    helper.sent.clear();
    if (this.helpers.some(Boolean)) this.fill(); else this.active?.finish();
  }
  /** `local` takes over whatever remains if all helpers fail. */
  runner(model: ImportedModel, local: PoseRunner): PoseRunner {
    const fallbacks = JSON.stringify([model.geometryFallbacks, model.geometryFrames]);
    for (const helper of this.helpers) {
      if (!helper || helper.resources === model.resources && helper.fallbacks === fallbacks) continue;
      helper.port.postMessage({ model: { ...model, instances: [] } } satisfies ToHelper);
      helper.resources = model.resources; helper.fallbacks = fallbacks; helper.prepared.clear();
    }
    return async (tasks, signal, report) => {
      signal.throwIfAborted();
      if (!tasks.length) return;
      const done = new Set<number>();
      if (this.helpers.some(Boolean)) await new Promise<void>((resolve, reject) => {
        const abort = () => run.finish(new DOMException("Aborted", "AbortError"));
        const run: Run = {
          tasks, waiting: tasks.map((_, i) => i), left: tasks.length,
          report: (task, verdict) => { done.add(task); report(task, verdict); },
          finish: error => {
            if (this.active === run) this.active = undefined;
            signal.removeEventListener("abort", abort);
            if (error) reject(error); else resolve();
          },
        };
        signal.addEventListener("abort", abort, { once: true });
        this.active = run;
        this.fill();
      });
      const rest = tasks.map((_, i) => i).filter(i => !done.has(i));
      if (rest.length) await local(rest.map(i => tasks[i]), signal, (i, verdict) => report(rest[i], verdict));
    };
  }
  private receive(helper: Helper, { id, verdict, error }: FromHelper) {
    const sent = helper.sent.get(id);
    if (!sent) return;
    helper.sent.delete(id);
    const { run, task } = sent;
    if (error) {
      if (run === this.active) run.finish(Object.assign(new Error(error.message), { name: error.name }));
    } else {
      // A verdict of a canceled check stays valid for the next one.
      run.report(task, verdict!);
      if (--run.left === 0 && run === this.active) run.finish();
    }
    this.fill();
  }
  private fill() {
    for (let queued = 0; queued < QUEUED; queued++) for (const helper of this.helpers) {
      const run = this.active;
      if (!run?.waiting.length) return;
      if (!helper || helper.sent.size > queued) continue;
      const task = this.take(run, helper), id = ++this.sequence;
      helper.sent.set(id, { run, task });
      helper.port.postMessage({ id, task: run.tasks[task] } satisfies ToHelper);
    }
  }
  /** Preparing geometry is expensive: prefer pairs of parts the helper already knows. */
  private take(run: Run, helper: Helper): number {
    let best = 0, most = -1;
    for (let i = 0; i < Math.min(LOOKAHEAD, run.waiting.length) && most < 2; i++) {
      const { a, b } = run.tasks[run.waiting[i]];
      const known = Number(helper.prepared.has(a.reference)) + Number(helper.prepared.has(b.reference));
      if (known > most) { most = known; best = i; }
    }
    const [task] = run.waiting.splice(best, 1), { a, b } = run.tasks[task];
    helper.prepared.add(a.reference).add(b.reference);
    return task;
  }
}
