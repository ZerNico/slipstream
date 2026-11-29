import { setLocale } from "@slipstream/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { preferredAudioTrack, wantedAudioLanguage } from "./audio-language.ts";

afterEach(() => setLocale("en"));

describe("wantedAudioLanguage", () => {
  it("reads App language as the language the app is in", () => {
    expect(wantedAudioLanguage("app")).toBe("en");
    setLocale("de");
    expect(wantedAudioLanguage("app")).toBe("de");
    expect(wantedAudioLanguage("fr")).toBe("fr");
    expect(wantedAudioLanguage("original")).toBeNull();
  });
});

describe("preferredAudioTrack", () => {
  // ExoPlayer names languages in ISO 639-1, the guide in 639-2; either matches.
  const tracks = [{ index: 3, language: "en" }, { index: 4, language: "ger" }, { index: 5 }];

  it("plays the wanted language's track among several", () => {
    expect(preferredAudioTrack(tracks, "de")).toBe(4);
    expect(preferredAudioTrack(tracks, "eng")).toBe(3);
  });

  it("plays the first track when none matches or the first is wanted", () => {
    expect(preferredAudioTrack(tracks, "fr")).toBe(3);
    expect(preferredAudioTrack(tracks, null)).toBe(3);
  });

  it("chooses nothing with one track or none", () => {
    expect(preferredAudioTrack([{ index: 0, language: "en" }], "de")).toBeUndefined();
    expect(preferredAudioTrack([], "de")).toBeUndefined();
  });
});
