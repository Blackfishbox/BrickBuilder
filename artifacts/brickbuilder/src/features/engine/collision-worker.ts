/** The only place that names the worker file, so that it is bundled once. */
export const startCollisionWorker = () =>
  new Worker(new URL("./collision-warning.worker.ts", import.meta.url), { type: "module" });
