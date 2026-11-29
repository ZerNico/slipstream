import {
  type AudioLanguagePreference,
  audioLanguageRequest,
  audioTrackFor,
} from "@slipstream/domain";
import { getLocale } from "@slipstream/i18n";

/*
 * The audio language on this device. ExoPlayer switches between a stream's tracks itself, so the
 * server sends them all (`audioTrackSelection`) and the player picks the preferred one; a sound
 * the server converts is the chosen track alone, so the session asks for the language too.
 */

/** What sessions ask for: the preference, "App language" read as the app's language now. */
export const wantedAudioLanguage = (preference: AudioLanguagePreference): string | null =>
  audioLanguageRequest(preference, getLocale());

/**
 * The track (react-native-video's `index`) to play while nobody picked one in the player: the
 * first in the wanted language, else the first track (as the server picks). None with fewer than
 * two tracks: there is nothing to choose.
 */
export const preferredAudioTrack = (
  tracks: ReadonlyArray<{ readonly index: number; readonly language?: string | undefined }>,
  wanted: string | null,
): number | undefined => {
  if (tracks.length < 2) return undefined;
  const position = audioTrackFor(
    tracks.map((track) => track.language),
    wanted,
  );
  return position === undefined ? undefined : tracks[position]?.index;
};
