import { Schema } from "effect";

/*
 * Audio languages. The guide and ffprobe name a track's language in ISO 639-2, in its
 * bibliographic ("ger", "fre") or terminological ("deu", "fra") spelling; apps name their own
 * language in BCP 47 ("de", "de-AT"). One key per language lets either side ask for the other.
 */

/** ISO 639-1 codes with the ISO 639-2 codes that mean the same language (B and T where they differ). */
const iso639: Readonly<Record<string, readonly string[]>> = {
  ar: ["ara"],
  bg: ["bul"],
  bs: ["bos"],
  ca: ["cat"],
  cs: ["ces", "cze"],
  cy: ["cym", "wel"],
  da: ["dan"],
  de: ["deu", "ger"],
  el: ["ell", "gre"],
  en: ["eng"],
  es: ["spa"],
  et: ["est"],
  eu: ["eus", "baq"],
  fa: ["fas", "per"],
  fi: ["fin"],
  fr: ["fra", "fre"],
  ga: ["gle"],
  he: ["heb"],
  hi: ["hin"],
  hr: ["hrv"],
  hu: ["hun"],
  hy: ["hye", "arm"],
  is: ["isl", "ice"],
  it: ["ita"],
  ja: ["jpn"],
  ka: ["kat", "geo"],
  ko: ["kor"],
  ku: ["kur"],
  lb: ["ltz"],
  lt: ["lit"],
  lv: ["lav"],
  mk: ["mkd", "mac"],
  ms: ["msa", "may"],
  nl: ["nld", "dut"],
  no: ["nor", "nob", "nno", "nb", "nn"],
  pl: ["pol"],
  pt: ["por"],
  ro: ["ron", "rum", "mo", "mol"],
  ru: ["rus"],
  sk: ["slk", "slo"],
  sl: ["slv"],
  sq: ["sqi", "alb"],
  sr: ["srp"],
  sv: ["swe"],
  th: ["tha"],
  tr: ["tur"],
  uk: ["ukr"],
  vi: ["vie"],
  zh: ["zho", "chi"],
};

const toKey: ReadonlyMap<string, string> = new Map(
  Object.entries(iso639).flatMap(([key, codes]) => [
    [key, key] as const,
    ...codes.map((code) => [code, key] as const),
  ]),
);

/** Codes that name no language: undetermined, multiple, none, uncoded, reserved for local use. */
const noLanguage = /^(?:und|mul|zxx|mis|qa[a-t][a-z]?)$/u;

/**
 * One key per language, whatever the spelling: "deu", "ger", "de", "DE" and "de-AT" are "de".
 * A code outside the table keeps its lower-cased primary subtag; "und", "mul" and the like,
 * which name no language, give `undefined`.
 */
export const languageKey = (code: string | undefined): string | undefined => {
  const primary = code?.trim().toLowerCase().split(/[-_]/u)[0] ?? "";
  if (!/^[a-z]{2,3}$/u.test(primary) || noLanguage.test(primary)) return undefined;
  return toKey.get(primary) ?? primary;
};

/** Whether two codes name the same language ("ger" and "de" do); never for codes naming none. */
export const sameLanguage = (a: string | undefined, b: string | undefined): boolean => {
  const key = languageKey(a);
  return key !== undefined && key === languageKey(b);
};

/**
 * The position of the audio track in `wanted`'s language among tracks in `languages` (stream
 * order); the first track when none matches or nothing is wanted. `undefined` without tracks.
 */
export const audioTrackFor = (
  languages: ReadonlyArray<string | undefined>,
  wanted: string | undefined,
): number | undefined => {
  if (languages.length === 0) return undefined;
  const found = languages.findIndex((language) => sameLanguage(language, wanted));
  return found >= 0 ? found : 0;
};

/**
 * The distinct languages of a stream's audio tracks, in stream order, when there is more than
 * one: what a player offers a language choice for. `undefined` for one language or none, so a
 * player shows nothing then.
 */
export const audioLanguagesOf = (
  languages: ReadonlyArray<string | undefined>,
): readonly string[] | undefined => {
  const keys = [
    ...new Set(languages.map(languageKey).filter((key): key is string => key !== undefined)),
  ];
  return keys.length > 1 ? keys : undefined;
};

/**
 * A device's audio language preference (Settings › This device, the player's audio menu): the
 * app's language (the default), the stream's first track as broadcast, or one language.
 */
export const AudioLanguagePreference = Schema.Literals([
  "app",
  "original",
  "de",
  "en",
  "fr",
  "it",
  "es",
  "tr",
  "pl",
]);
export type AudioLanguagePreference = typeof AudioLanguagePreference.Type;

/** Every choice in menu order: App language, Original, then the languages. */
export const audioLanguagePreferences: readonly AudioLanguagePreference[] =
  AudioLanguagePreference.literals;

/** What a device prefers until someone changes it. */
export const defaultAudioLanguagePreference: AudioLanguagePreference = "app";

/** A stored value as a preference; the default for anything unknown. */
export const parseAudioLanguagePreference = (value: unknown): AudioLanguagePreference =>
  audioLanguagePreferences.find((choice) => choice === value) ?? defaultAudioLanguagePreference;

/**
 * The language a playback session asks for (`audioLanguage`): the app's language for "app"
 * (`appLanguage`, BCP 47), the chosen one, or "" for the first track ("original"). An empty
 * string, unlike leaving the field out, also clears an earlier choice on a session update.
 */
export const audioLanguageRequest = (
  preference: AudioLanguagePreference,
  appLanguage: string,
): string =>
  preference === "original"
    ? ""
    : preference === "app"
      ? (languageKey(appLanguage) ?? "")
      : preference;
