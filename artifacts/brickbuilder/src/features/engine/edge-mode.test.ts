import { describe, expect, it } from "vitest";
import { nextEdgeMode, readEdgeModePreference } from "./edge-mode";

describe("edge mode preference", () => {
  it("cycles from no edges to thin black, thin white, then no edges", () => {
    expect(nextEdgeMode("off")).toBe("thin");
    expect(nextEdgeMode("thin")).toBe("thin-white");
    expect(nextEdgeMode("thin-white")).toBe("off");
  });

  it("defaults to no edges and migrates saved thick edges to thin white", () => {
    expect(readEdgeModePreference(null)).toBe("off");
    expect(readEdgeModePreference("false")).toBe("off");
    expect(readEdgeModePreference("true")).toBe("thin-white");
    expect(readEdgeModePreference("thick")).toBe("thin-white");
    expect(readEdgeModePreference("thin")).toBe("thin");
    expect(readEdgeModePreference("thin-white")).toBe("thin-white");
    expect(readEdgeModePreference("unexpected")).toBe("off");
  });
});
