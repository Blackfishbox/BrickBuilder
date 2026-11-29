// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

class MockAudio {
  currentTime = 0;
  preload = "";
  load = vi.fn();
  play = vi.fn(() => Promise.resolve());
  pause = vi.fn();
}

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.doUnmock("@capacitor/core");
  vi.resetModules();
});

it("plays the matching sound file and restarts it when triggered again", async () => {
  const { playSoundEffect } = await import("./sound-effects");
  const audioPlayers: MockAudio[] = [];
  vi.stubGlobal("Audio", class extends MockAudio {
    constructor(public src: string) {
      super();
      audioPlayers.push(this);
    }
  });

  playSoundEffect("brickPlacement");
  expect(audioPlayers[0].src).toBe("/audio/brick-placement.wav");
  expect(audioPlayers[0].preload).toBe("auto");
  expect(audioPlayers[0].play).toHaveBeenCalledOnce();

  audioPlayers[0].currentTime = 0.3;
  playSoundEffect("brickPlacement");
  expect(audioPlayers).toHaveLength(1);
  expect(audioPlayers[0].currentTime).toBe(0);
  expect(audioPlayers[0].play).toHaveBeenCalledTimes(2);
});

it("plays the supplied model-assembly sound when loading starts", async () => {
  const { playSoundEffect } = await import("./sound-effects");
  const audioPlayers: MockAudio[] = [];
  vi.stubGlobal("Audio", class extends MockAudio {
    constructor(public src: string) {
      super();
      audioPlayers.push(this);
    }
  });

  playSoundEffect("modelLoaded");

  expect(audioPlayers).toHaveLength(1);
  expect(audioPlayers[0].src).toBe("/audio/model-loaded.wav");
  expect(audioPlayers[0].play).toHaveBeenCalledOnce();
});

it("preloads the model sound and reuses the player for the first animation wave", async () => {
  const { playSoundEffect, preloadSoundEffect } = await import("./sound-effects");
  const audioPlayers: MockAudio[] = [];
  vi.stubGlobal("Audio", class extends MockAudio {
    constructor(public src: string) {
      super();
      audioPlayers.push(this);
    }
  });

  preloadSoundEffect("modelLoaded");
  playSoundEffect("modelLoaded");

  expect(audioPlayers).toHaveLength(1);
  expect(audioPlayers[0].load).toHaveBeenCalledOnce();
  expect(audioPlayers[0].play).toHaveBeenCalledOnce();
});

it("preloads the brick placement sound before the first placement", async () => {
  const { playSoundEffect, preloadSoundEffect } = await import("./sound-effects");
  const audioPlayers: MockAudio[] = [];
  vi.stubGlobal("Audio", class extends MockAudio {
    constructor(public src: string) {
      super();
      audioPlayers.push(this);
    }
  });

  preloadSoundEffect("brickPlacement");
  playSoundEffect("brickPlacement");

  expect(audioPlayers).toHaveLength(1);
  expect(audioPlayers[0].src).toBe("/audio/brick-placement.wav");
  expect(audioPlayers[0].load).toHaveBeenCalledOnce();
  expect(audioPlayers[0].play).toHaveBeenCalledOnce();
});

it("persists the sound preference, stops active audio, and blocks playback while muted", async () => {
  const {
    areSoundEffectsEnabled,
    playSoundEffect,
    setSoundEffectsEnabled,
    SOUND_EFFECTS_ENABLED_STORAGE_KEY,
  } = await import("./sound-effects");
  const audioPlayers: MockAudio[] = [];
  vi.stubGlobal("Audio", class extends MockAudio {
    constructor(public src: string) {
      super();
      audioPlayers.push(this);
    }
  });

  playSoundEffect("brickPlacement");
  const placementAudio = audioPlayers[0];
  setSoundEffectsEnabled(false);

  expect(areSoundEffectsEnabled()).toBe(false);
  expect(localStorage.getItem(SOUND_EFFECTS_ENABLED_STORAGE_KEY)).toBe("false");
  expect(placementAudio.pause).toHaveBeenCalledOnce();
  expect(placementAudio.currentTime).toBe(0);
  playSoundEffect("brickPlacement");
  expect(placementAudio.play).toHaveBeenCalledOnce();

  setSoundEffectsEnabled(true);
  expect(areSoundEffectsEnabled()).toBe(true);
  expect(localStorage.getItem(SOUND_EFFECTS_ENABLED_STORAGE_KEY)).toBe("true");
  playSoundEffect("brickPlacement");
  expect(placementAudio.play).toHaveBeenCalledTimes(2);
});

it("restores a saved muted preference when the sound module reloads", async () => {
  const { setSoundEffectsEnabled, SOUND_EFFECTS_ENABLED_STORAGE_KEY } = await import("./sound-effects");
  setSoundEffectsEnabled(false);
  expect(localStorage.getItem(SOUND_EFFECTS_ENABLED_STORAGE_KEY)).toBe("false");

  vi.resetModules();
  const reloaded = await import("./sound-effects");
  expect(reloaded.areSoundEffectsEnabled()).toBe(false);
});

it("retries a blocked startup sound from the first user gesture during loading", async () => {
  const { MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT, MODEL_SOUND_AUTOPLAY_CLEARED_EVENT, playSoundEffect } = await import("./sound-effects");
  const audioPlayers: MockAudio[] = [];
  const blocked = vi.fn();
  const cleared = vi.fn();
  window.addEventListener(MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT, blocked);
  window.addEventListener(MODEL_SOUND_AUTOPLAY_CLEARED_EVENT, cleared);
  vi.stubGlobal("Audio", class extends MockAudio {
    constructor(public src: string) {
      super();
      this.play.mockRejectedValueOnce(Object.assign(new Error("Autoplay blocked"), { name: "NotAllowedError" }));
      audioPlayers.push(this);
    }
  });

  playSoundEffect("modelLoaded");
  await Promise.resolve();
  expect(audioPlayers[0].play).toHaveBeenCalledOnce();
  expect(blocked).toHaveBeenCalledOnce();

  window.dispatchEvent(new Event("pointerdown"));

  expect(audioPlayers[0].play).toHaveBeenCalledTimes(2);
  expect(cleared).toHaveBeenCalledOnce();
  window.removeEventListener(MODEL_SOUND_AUTOPLAY_BLOCKED_EVENT, blocked);
  window.removeEventListener(MODEL_SOUND_AUTOPLAY_CLEARED_EVENT, cleared);
});

it("cancels a blocked model-load sound before later gestures can play it", async () => {
  const { cancelPendingModelSound, playSoundEffect } = await import("./sound-effects");
  const audioPlayers: MockAudio[] = [];
  vi.stubGlobal("Audio", class extends MockAudio {
    constructor(public src: string) {
      super();
      this.play.mockRejectedValueOnce(Object.assign(new Error("Autoplay blocked"), { name: "NotAllowedError" }));
      audioPlayers.push(this);
    }
  });

  playSoundEffect("modelLoaded");
  await Promise.resolve();
  expect(audioPlayers[0].play).toHaveBeenCalledOnce();

  cancelPendingModelSound();
  window.dispatchEvent(new Event("pointerdown"));

  expect(audioPlayers[0].play).toHaveBeenCalledOnce();
});

it("uses the native Android player to preload and start model audio", async () => {
  const nativeModelSound = {
    preload: vi.fn().mockResolvedValue(undefined),
    play: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
  };
  vi.doMock("@capacitor/core", () => ({
    Capacitor: { getPlatform: () => "android" },
    registerPlugin: () => nativeModelSound,
  }));
  const { preloadSoundEffect, playSoundEffect } = await import("./sound-effects");

  preloadSoundEffect("modelLoaded");
  playSoundEffect("modelLoaded");

  expect(nativeModelSound.preload).toHaveBeenCalledOnce();
  expect(nativeModelSound.play).toHaveBeenCalledOnce();
});

it("stops native model audio when sound effects are disabled", async () => {
  const nativeModelSound = {
    preload: vi.fn().mockResolvedValue(undefined),
    play: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
  };
  vi.doMock("@capacitor/core", () => ({
    Capacitor: { getPlatform: () => "android" },
    registerPlugin: () => nativeModelSound,
  }));
  const { setSoundEffectsEnabled } = await import("./sound-effects");

  setSoundEffectsEnabled(false);
  expect(nativeModelSound.stop).toHaveBeenCalledOnce();
});

it("does not fall back to browser playback if native audio fails after muting", async () => {
  let rejectNativePlay!: (reason: Error) => void;
  const nativeModelSound = {
    preload: vi.fn().mockResolvedValue(undefined),
    play: vi.fn(() => new Promise<void>((_resolve, reject) => { rejectNativePlay = reject; })),
    stop: vi.fn().mockResolvedValue(undefined),
  };
  vi.doMock("@capacitor/core", () => ({
    Capacitor: { getPlatform: () => "android" },
    registerPlugin: () => nativeModelSound,
  }));
  const audioPlayers: MockAudio[] = [];
  vi.stubGlobal("Audio", class extends MockAudio {
    constructor(public src: string) {
      super();
      audioPlayers.push(this);
    }
  });
  const { playSoundEffect, setSoundEffectsEnabled } = await import("./sound-effects");

  playSoundEffect("modelLoaded");
  setSoundEffectsEnabled(false);
  rejectNativePlay(new Error("Native player failed"));
  await Promise.resolve();

  expect(audioPlayers).toHaveLength(0);
});

it("still mutes future sounds when an older Android plugin has no stop method", async () => {
  vi.doMock("@capacitor/core", () => ({
    Capacitor: { getPlatform: () => "android" },
    registerPlugin: () => ({ preload: vi.fn(), play: vi.fn() }),
  }));
  const { areSoundEffectsEnabled, setSoundEffectsEnabled } = await import("./sound-effects");

  expect(() => setSoundEffectsEnabled(false)).not.toThrow();
  expect(areSoundEffectsEnabled()).toBe(false);
});

it("ignores playback failures so they cannot interrupt editor actions", async () => {
  const { playSoundEffect } = await import("./sound-effects");
  vi.stubGlobal("Audio", class extends MockAudio {
    constructor(public src: string) {
      super();
      this.play.mockRejectedValue(new Error("Playback blocked"));
    }
  });

  expect(() => playSoundEffect("modelLoaded")).not.toThrow();
  await Promise.resolve();
});
