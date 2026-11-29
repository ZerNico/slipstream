import { useEffect, useRef } from "react";
import type { PlaybackSessionUpdate } from "@slipstream/api";
import { audioLanguageRequest } from "@slipstream/domain";
import { useLocale } from "~/i18n/locale.ts";
import { usePlayerPrefs } from "./player-prefs.ts";

/**
 * The audio language this browser asks a session for (`audioLanguage`): its preference, with
 * "App language" read as the language the app is in now, `null` for the first track.
 */
export const useWantedAudioLanguage = (): string | null => {
  const { audioLanguage } = usePlayerPrefs();
  return audioLanguageRequest(audioLanguage, useLocale());
};

/**
 * Keeps a session's audio language on `wanted`. `opening` gives the language to open a session
 * with and remembers it; afterwards a change (the preference, the app's language) is sent as an
 * update, whose answer is another playlist when the delivery changes (hls.js plays only a
 * stream's first track, so the server sends the wanted one alone). The player loads that at the
 * position it was at, as for a quality change.
 */
export const useSessionAudioLanguage = (
  id: string | undefined,
  wanted: string | null,
  send: (patch: PlaybackSessionUpdate) => Promise<unknown>,
): { readonly opening: () => string | null } => {
  const applied = useRef(wanted);
  useEffect(() => {
    if (id === undefined || applied.current === wanted) return;
    applied.current = wanted;
    void send({ audioLanguage: wanted });
  }, [id, wanted, send]);
  return {
    opening: () => {
      applied.current = wanted;
      return wanted;
    },
  };
};
