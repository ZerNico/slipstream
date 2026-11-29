import { describe, expect, it } from "vitest";
import {
  audioLanguageRequest,
  audioLanguagesOf,
  audioTrackFor,
  languageKey,
  parseAudioLanguagePreference,
  sameLanguage,
} from "../src/audio-language.ts";

describe("languageKey", () => {
  it("reads ISO 639-2 bibliographic and terminological codes and BCP 47 tags as one key", () => {
    for (const code of ["deu", "ger", "de", "DE", "Ger", " deu ", "de-AT", "de_CH"]) {
      expect(languageKey(code)).toBe("de");
    }
    expect(languageKey("fre")).toBe("fr");
    expect(languageKey("fra")).toBe("fr");
    expect(languageKey("dut")).toBe("nl");
    expect(languageKey("eng")).toBe("en");
    expect(languageKey("spa")).toBe("es");
    expect(languageKey("tur")).toBe("tr");
    expect(languageKey("pol")).toBe("pl");
  });

  it("keeps a code outside the table, lower-cased", () => {
    expect(languageKey("NDS")).toBe("nds");
  });

  it("names no language for undetermined, multiple, local or malformed codes", () => {
    for (const code of [
      undefined,
      "",
      "und",
      "mul",
      "zxx",
      "mis",
      "qaa",
      "qad",
      "qbc",
      "qtz",
      "x",
      "deutsch",
      "1",
    ]) {
      expect(languageKey(code)).toBeUndefined();
    }
  });
});

describe("sameLanguage", () => {
  it("matches equivalents and never matches codes naming no language", () => {
    expect(sameLanguage("ger", "de")).toBe(true);
    expect(sameLanguage("deu", "GER")).toBe(true);
    expect(sameLanguage("fre", "fra")).toBe(true);
    expect(sameLanguage("eng", "de")).toBe(false);
    expect(sameLanguage("und", "und")).toBe(false);
    expect(sameLanguage(undefined, undefined)).toBe(false);
  });
});

describe("audioTrackFor", () => {
  it("finds the first track in the wanted language, else the first track", () => {
    expect(audioTrackFor(["deu", "eng", "en"], "en")).toBe(1);
    expect(audioTrackFor(["deu", "eng"], "fr")).toBe(0);
    expect(audioTrackFor(["deu", undefined], undefined)).toBe(0);
    expect(audioTrackFor(["deu", "eng"], "")).toBe(0);
    expect(audioTrackFor([], "de")).toBeUndefined();
  });
});

describe("audioLanguagesOf", () => {
  it("lists distinct languages only when there is a choice", () => {
    expect(audioLanguagesOf(["deu", "eng", "ger"])).toEqual(["de", "en"]);
    expect(audioLanguagesOf(["deu", "ger"])).toBeUndefined();
    expect(audioLanguagesOf(["deu", "und"])).toBeUndefined();
    expect(audioLanguagesOf([])).toBeUndefined();
  });
});

describe("audio language preference", () => {
  it("asks for the app's language, a chosen one, or the first track", () => {
    expect(audioLanguageRequest("app", "de")).toBe("de");
    expect(audioLanguageRequest("app", "en-GB")).toBe("en");
    expect(audioLanguageRequest("fr", "de")).toBe("fr");
    expect(audioLanguageRequest("original", "de")).toBeNull();
  });

  it("reads stored values, defaulting to the app's language", () => {
    expect(parseAudioLanguagePreference("original")).toBe("original");
    expect(parseAudioLanguagePreference("klingon")).toBe("app");
    expect(parseAudioLanguagePreference(undefined)).toBe("app");
  });
});
