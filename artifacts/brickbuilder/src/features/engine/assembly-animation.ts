import type { Affine } from "../formats/types";

export interface AssemblyAnimationPart {
  id: string;
  bottom: number;
  matrix: Affine;
}

export interface AssemblyAnimationOptions {
  onTransform(id: string, matrix: Affine): void;
  requestFrame(callback: FrameRequestCallback): number;
  cancelFrame(handle: number): void;
  onStart?: () => void;
  onComplete?: () => void;
  dropDistance?: number;
  totalDurationMs?: number;
  maxWaves?: number;
}

interface RuntimePart extends AssemblyAnimationPart {
  elevatedMatrix: Affine;
}

const LDU_PER_STUD = 20;
const HIDDEN_DISTANCE_LDU = 200_000;
const DEFAULT_TOTAL_DURATION_MS = 3000;
const MAX_PARTS_PER_WAVE = 512;

/** Reveal and drop model parts in bottom-to-top waves without changing source transforms. */
export function startAssemblyAnimation(
  parts: readonly AssemblyAnimationPart[],
  options: AssemblyAnimationOptions,
): () => void {
  const seen = new Set<string>();
  const ordered: RuntimePart[] = [];
  for (const part of parts) {
    if (!Number.isFinite(part.bottom) || seen.has(part.id)) continue;
    seen.add(part.id);
    const elevatedMatrix = [...part.matrix] as Affine;
    elevatedMatrix[7] -= HIDDEN_DISTANCE_LDU;
    ordered.push({ ...part, elevatedMatrix });
  }
  if (!ordered.length) return () => {};

  ordered.sort((a, b) => a.bottom - b.bottom);
  const desiredWaves = Math.max(
    Math.ceil(Math.sqrt(ordered.length)),
    Math.ceil(ordered.length / MAX_PARTS_PER_WAVE),
  );
  const waveCount = Math.min(Math.max(1, options.maxWaves ?? 36), desiredWaves);
  const partsPerWave = Math.ceil(ordered.length / waveCount);
  const dropDistance = options.dropDistance ?? 2;
  const totalDurationMs = options.totalDurationMs ?? DEFAULT_TOTAL_DURATION_MS;
  const waveDurationMs = totalDurationMs / waveCount;
  const minFrameInterval = ordered.length >= 20_000 ? 1000 / 30 : 1000 / 60;

  let active = true;
  let started = false;
  let startTime: number | undefined;
  let lastUpdate = -Infinity;
  let frame: number | null = null;
  let completedWaves = 0;

  for (const part of ordered) options.onTransform(part.id, part.elevatedMatrix);

  const finish = () => {
    if (!active) return;
    active = false;
    frame = null;
    options.onComplete?.();
  };

  const tick: FrameRequestCallback = timestamp => {
    if (!active) return;
    startTime ??= timestamp;
    const elapsed = Math.max(0, timestamp - startTime);
    if (elapsed < totalDurationMs && timestamp - lastUpdate < minFrameInterval) {
      frame = options.requestFrame(tick);
      return;
    }
    lastUpdate = timestamp;

    const targetCompletedWaves = elapsed >= totalDurationMs
      ? waveCount
      : Math.min(waveCount, Math.floor(elapsed / waveDurationMs));
    while (completedWaves < targetCompletedWaves) {
      const start = completedWaves * partsPerWave;
      const end = Math.min(ordered.length, start + partsPerWave);
      for (let index = start; index < end; index++) {
        const part = ordered[index];
        options.onTransform(part.id, part.matrix);
      }
      completedWaves++;
    }
    if (elapsed >= totalDurationMs) {
      finish();
      return;
    }

    const currentWave = completedWaves;
    const progress = Math.min(1, (elapsed - currentWave * waveDurationMs) / waveDurationMs);
    const eased = 1 - (1 - progress) ** 3;
    const start = currentWave * partsPerWave;
    const end = Math.min(ordered.length, start + partsPerWave);
    for (let index = start; index < end; index++) {
      const part = ordered[index];
      const matrix = part.elevatedMatrix;
      matrix[7] = part.matrix[7] - dropDistance * LDU_PER_STUD * (1 - eased);
      options.onTransform(part.id, matrix);
    }
    if (!started) {
      started = true;
      options.onStart?.();
    }
    frame = options.requestFrame(tick);
  };

  frame = options.requestFrame(tick);
  return () => {
    if (!active) return;
    active = false;
    if (frame !== null) options.cancelFrame(frame);
    frame = null;
    for (const part of ordered) options.onTransform(part.id, part.matrix);
  };
}
