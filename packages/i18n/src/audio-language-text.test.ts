import type { AudioLanguagePreference } from "@slipstream/domain";
import { afterEach, describe, expect, it } from "vitest";
import { audioLanguageLabel } from "./audio-language-text.ts";
import { setLocale } from "./runtime.ts";

afterEach(() => setLocale("en"));

const every: readonly AudioLanguagePreference[] = [
  "app",
  "original",
  "de",
  "en",
  "fr",
  "it",
  "es",
  "tr",
  "pl",
];

describe("audioLanguageLabel", () => {
  it("names every choice", () => {
    expect(every.map(audioLanguageLabel)).toEqual([
      "App language",
      "Original (first track)",
      "German",
      "English",
      "French",
      "Italian",
      "Spanish",
      "Turkish",
      "Polish",
    ]);
  });

  it("follows the language in effect", () => {
    setLocale("de");
    expect(audioLanguageLabel("en")).toBe("Englisch");
    expect(audioLanguageLabel("app")).toBe("Sprache der App");
  });
});
