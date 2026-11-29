// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

class MockAudio {
  currentTime = 0;
  preload = "";
  load = vi.fn();
  play = vi.fn(() => Promise.resolve());
}

afterEach(() => {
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
  const nativeModelSound = { preload: vi.fn().mockResolvedValue(undefined), play: vi.fn().mockResolvedValue(undefined) };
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
