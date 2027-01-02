const INPUTS = ["pointerdown", "pointermove", "wheel", "touchmove", "keydown"] as const;

/**
 * Runs `step` again and again, but only while the app is visible and nobody has
 * touched it for `quiet` milliseconds. Any input aborts the running step, which
 * is then repeated at the next opportunity. A step returns the pause before the
 * next one, or null when nothing is left to do. Returns the function that ends it.
 */
export function runWhenIdle(step: (signal: AbortSignal) => Promise<number | null>, quiet: number): () => void {
  let lastInput = performance.now();
  let timer = 0;
  let controller: AbortController | undefined;
  let stopped = false;
  const onInput = () => { lastInput = performance.now(); controller?.abort(); };
  const stop = () => {
    stopped = true;
    window.clearTimeout(timer);
    controller?.abort();
    for (const input of INPUTS) window.removeEventListener(input, onInput, true);
  };
  const wait = (milliseconds: number) => { if (!stopped) timer = window.setTimeout(check, milliseconds); };
  const check = () => {
    const rest = lastInput + quiet - performance.now();
    if (rest > 0 || document.hidden) { wait(rest > 0 ? rest : quiet); return; }
    controller = new AbortController();
    const { signal } = controller;
    step(signal).then(
      next => { if (next === null) stop(); else wait(next); },
      () => { if (signal.aborted) wait(quiet); else stop(); },
    );
  };
  for (const input of INPUTS) window.addEventListener(input, onInput, { capture: true, passive: true });
  wait(quiet);
  return stop;
}
