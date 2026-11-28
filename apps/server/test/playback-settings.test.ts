/**
 * The stored playback settings: a value saved before "Simultaneous picture conversions" existed
 * keeps its other choices and reads as no limit; one that no longer decodes is the defaults.
 */
import { describe, expect, it } from "vitest";
import { initialPlaybackSettings, readStoredPlayback } from "../src/settings/service.ts";

describe("stored playback settings", () => {
  it("keeps a saved limit", () => {
    const saved = JSON.stringify({ ...initialPlaybackSettings, pictureConversions: "auto" });
    expect(readStoredPlayback(saved).pictureConversions).toBe("auto");
  });

  it("falls back to the defaults for nothing saved or a value that no longer decodes", () => {
    expect(readStoredPlayback(undefined)).toEqual(initialPlaybackSettings);
    expect(readStoredPlayback('{"pictureConversions":"many"}')).toEqual(initialPlaybackSettings);
  });
});
