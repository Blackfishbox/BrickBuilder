export type SoundEffect = "brickPlacement" | "modelLoaded" | "inventorySpread";

const SOUND_FILES: Record<SoundEffect, string> = {
  brickPlacement: "brick-placement.wav",
  modelLoaded: "model-loaded.wav",
  inventorySpread: "inventory-spread.wav",
};

const audioPlayers = new Map<SoundEffect, HTMLAudioElement>();

export function playSoundEffect(effect: SoundEffect): void {
  if (typeof window === "undefined" || typeof Audio === "undefined") return;

  try {
    let player = audioPlayers.get(effect);
    if (!player) {
      player = new Audio(`${import.meta.env.BASE_URL}audio/${SOUND_FILES[effect]}`);
      player.preload = "auto";
      audioPlayers.set(effect, player);
    }

    player.currentTime = 0;
    void player.play().catch(() => undefined);
  } catch {
    // Sound is optional; autoplay restrictions or unavailable audio must not
    // interrupt placing, loading, or spreading parts.
  }
}
