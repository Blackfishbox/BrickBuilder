import { Capacitor, registerPlugin } from "@capacitor/core";

export type SoundEffect = "brickPlacement" | "modelLoaded" | "inventorySpread";

export const MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT = "brickbuilder:model-sound-autoplay-blocked";
export const MODEL_SOUND_AUTOPLAY_CLEARED_EVENT = "brickbuilder:model-sound-autoplay-cleared";

const SOUND_FILES: Record<SoundEffect, string> = {
  brickPlacement: "brick-placement.wav",
  modelLoaded: "model-loaded.wav",
  inventorySpread: "inventory-spread.wav",
};

const audioPlayers = new Map<SoundEffect, HTMLAudioElement>();
const preloadedEffects = new Set<SoundEffect>();
const GESTURE_EVENTS = ["pointerdown", "touchend", "keydown"] as const;
const MODEL_SOUND_GESTURE_WINDOW_MS = 3000;
let pendingModelSound: HTMLAudioElement | null = null;
let pendingModelSoundUntil = 0;
let pendingModelSoundTimeout: number | undefined;
let gestureListenersInstalled = false;

interface NativeModelSoundPlugin {
  preload(): Promise<void>;
  play(): Promise<void>;
}

const nativeModelSound = registerPlugin<NativeModelSoundPlugin>("ModelSound");

function isNativeAndroid(): boolean {
  try {
    return Capacitor.getPlatform() === "android";
  } catch {
    return false;
  }
}

function getAudioPlayer(effect: SoundEffect): HTMLAudioElement {
  let player = audioPlayers.get(effect);
  if (!player) {
    player = new Audio(`${import.meta.env.BASE_URL}audio/${SOUND_FILES[effect]}`);
    player.preload = "auto";
    audioPlayers.set(effect, player);
  }
  return player;
}

function clearPendingModelSound(): void {
  const wasPending = pendingModelSound !== null;
  pendingModelSound = null;
  pendingModelSoundUntil = 0;
  if (pendingModelSoundTimeout !== undefined && typeof window !== "undefined") {
    window.clearTimeout(pendingModelSoundTimeout);
    pendingModelSoundTimeout = undefined;
  }
  if (wasPending && typeof window !== "undefined") {
    window.dispatchEvent(new Event(MODEL_SOUND_AUTOPLAY_CLEARED_EVENT));
  }
}

function playPendingModelSoundFromGesture(): void {
  const player = pendingModelSound;
  const stillRelevant = player && Date.now() <= pendingModelSoundUntil;
  clearPendingModelSound();
  if (!player || !stillRelevant) return;
  try {
    player.currentTime = 0;
    void player.play().catch(() => undefined);
  } catch {
    // A blocked or unavailable sound must not interrupt the user's gesture.
  }
}

function deferModelSoundUntilGesture(player: HTMLAudioElement): void {
  pendingModelSound = player;
  pendingModelSoundUntil = Date.now() + MODEL_SOUND_GESTURE_WINDOW_MS;
  if (pendingModelSoundTimeout !== undefined) window.clearTimeout(pendingModelSoundTimeout);
  pendingModelSoundTimeout = window.setTimeout(clearPendingModelSound, MODEL_SOUND_GESTURE_WINDOW_MS);
  window.dispatchEvent(new Event(MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT));
  if (gestureListenersInstalled) return;
  for (const eventName of GESTURE_EVENTS) {
    window.addEventListener(eventName, playPendingModelSoundFromGesture, { capture: true, passive: true });
  }
  gestureListenersInstalled = true;
}

/** Cancel a blocked model-load sound when leaving the loading/presentation context. */
export function cancelPendingModelSound(): void {
  clearPendingModelSound();
}

function preloadBrowserSound(effect: SoundEffect): void {
  if (typeof window === "undefined" || typeof Audio === "undefined" || preloadedEffects.has(effect)) return;
  try {
    getAudioPlayer(effect).load();
    preloadedEffects.add(effect);
  } catch {
    // Preloading is optional; playback can still try to load the file later.
  }
}

function playBrowserSound(effect: SoundEffect): void {
  if (typeof window === "undefined" || typeof Audio === "undefined") return;
  try {
    const player = getAudioPlayer(effect);
    player.currentTime = 0;
    void player.play().catch(error => {
      if (effect === "modelLoaded" && (error as { name?: string } | null)?.name === "NotAllowedError") {
        deferModelSoundUntilGesture(player);
      }
    });
  } catch {
    // Sound is optional; autoplay restrictions or unavailable audio must not
    // interrupt placing, loading, or spreading parts.
  }
}

export function preloadSoundEffect(effect: SoundEffect): void {
  if (effect === "modelLoaded" && isNativeAndroid()) {
    void nativeModelSound.preload().catch(() => preloadBrowserSound(effect));
    return;
  }
  preloadBrowserSound(effect);
}

export function playSoundEffect(effect: SoundEffect): void {
  if (effect === "modelLoaded" && isNativeAndroid()) {
    void nativeModelSound.play().catch(() => playBrowserSound(effect));
    return;
  }
  playBrowserSound(effect);
}
