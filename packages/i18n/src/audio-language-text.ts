import type { AudioLanguagePreference } from "@slipstream/domain";
import type { MessageKey } from "./catalogue.ts";
import { m } from "./runtime.ts";

const keys = {
  app: "audio_language_app",
  original: "audio_language_original",
  de: "audio_language_de",
  en: "audio_language_en",
  fr: "audio_language_fr",
  it: "audio_language_it",
  es: "audio_language_es",
  tr: "audio_language_tr",
  pl: "audio_language_pl",
} as const satisfies Record<AudioLanguagePreference, MessageKey>;

/**
 * A device's audio language preference as Settings and the player name it, in the language in
 * effect: "App language", "Original (first track)", "German".
 */
export const audioLanguageLabel = (preference: AudioLanguagePreference): string =>
  m[keys[preference]]();
