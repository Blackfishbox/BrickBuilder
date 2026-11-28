// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { playSoundEffect } from "./sound-effects";

class MockAudio {
  currentTime = 0;
  preload = "";
  play = vi.fn(() => Promise.resolve());
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("plays the matching sound file and restarts it when triggered again", () => {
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

it("plays the supplied model-assembly sound when loading starts", () => {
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

it("ignores playback failures so they cannot interrupt editor actions", async () => {
  vi.stubGlobal("Audio", class extends MockAudio {
    constructor(public src: string) {
      super();
      this.play.mockRejectedValue(new Error("Playback blocked"));
    }
  });

  expect(() => playSoundEffect("modelLoaded")).not.toThrow();
  await Promise.resolve();
});
