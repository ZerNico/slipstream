import type { PlaybackSession, PlaybackSessionUpdate } from "@slipstream/api";
import type { NetworkKind, QualityRequest } from "@slipstream/domain";
import { DateTime } from "effect";
import * as Network from "expo-network";
import { useCallback, useEffect, useRef, useState } from "react";
import { resolveServerUrl } from "../api/client.ts";
import { apiActions } from "../api/queries.ts";
import { useSession } from "../session/session-context.ts";
import {
  samePlaylist,
  networkKindFor,
  sessionRequest,
  startBitrate,
  startSession,
  type PlayTarget,
  type SessionFailure,
} from "./playback.ts";
import { deviceCapabilities } from "./native-media.ts";

/** A started playback session, ready for the player. */
export interface ReadySession {
  readonly id: PlaybackSession["id"];
  /** Absolute playlist URL with the server's signed token; another quality replaces it. */
  readonly uri: string;
  /** Resume or start-over instant (epoch ms), when the server named one. */
  readonly startAt: number | undefined;
  /**
   * The session's ladder, best first (the playback stats find the rung playing in it); another
   * playlist replaces it.
   */
  readonly rungs: PlaybackSession["rungs"];
  /** The bandwidth estimate the player starts with (`startBitrate`), fixed with `uri`. */
  readonly startBitrate: number | undefined;
  /** The stream's audio languages when it has more than one: Options offers the choice then. */
  readonly audioLanguages: PlaybackSession["audioLanguages"];
}

/** Where the session stands. */
export type SessionState =
  | { readonly _tag: "Starting" }
  | { readonly _tag: "Ready"; readonly session: ReadySession }
  | { readonly _tag: "Failed"; readonly failure: SessionFailure };

/** How the device is connected right now; the home network when that cannot be read. */
const currentNetwork = (): Promise<NetworkKind> =>
  Network.getNetworkStateAsync().then(
    (state) => networkKindFor(state.type),
    () => "lan" as const,
  );

const unexpected: SessionState = { _tag: "Failed", failure: { _tag: "Other" } };

/** A ready session playing another playlist: its URL, ladder and start estimate change together. */
const swapped = (ready: ReadySession, uri: string, session: PlaybackSession): ReadySession => ({
  ...ready,
  uri,
  rungs: session.rungs,
  startBitrate: startBitrate(session.rungs),
});

/**
 * Starts a playback session for `target` (POST /playback/sessions with this device's
 * capabilities and whether it is on mobile data) and ends it when the player closes, so the
 * server can release the capture or conversion behind it. Closing while the session is still
 * being created does not abort the request: the server may already hold a capture for it, so
 * the hook waits for the answer and ends that session.
 *
 * The signed playlist URL lasts as long as the sign-in, so it is never renewed. `update`
 * reports a new speed; `changeQuality` asks for another quality on the same session and swaps in
 * the playlist the server answers with (the player keeps its position across the swap). The
 * session starts with `quality` and `audioLanguage` (`null` for the first track), read once;
 * `changeAudioLanguage` asks for another language like `changeQuality`. Pass a memoised
 * `target`: a new object starts a new session.
 */
export const usePlaybackSession = (
  target: PlayTarget | undefined,
  quality: QualityRequest = { _tag: "Auto" },
  audioLanguage: string | null = null,
): {
  readonly state: SessionState;
  readonly update: (patch: PlaybackSessionUpdate) => void;
  readonly changeQuality: (quality: QualityRequest) => void;
  readonly changeAudioLanguage: (audioLanguage: string | null) => void;
} => {
  const { stored, runAction } = useSession();
  const baseUrl = stored.server?.url;
  const [state, setState] = useState<SessionState>({ _tag: "Starting" });
  const current = useRef<ReadySession["id"] | undefined>(undefined);
  // The quality the next session starts with; a change on a running session goes through
  // `changeQuality`, so it never restarts the session.
  const startQuality = useRef(quality);
  const startAudioLanguage = useRef(audioLanguage);

  useEffect(() => {
    if (target === undefined || baseUrl === undefined) return;
    let closed = false;
    let started: ReadySession["id"] | undefined;
    const end = (id: ReadySession["id"]) => {
      runAction(apiActions.endPlayback(id)).catch(() => undefined);
    };
    const playlist = (session: PlaybackSession) => resolveServerUrl(baseUrl, session.playlistUrl);
    currentNetwork()
      .then((network) =>
        runAction(
          startSession(
            sessionRequest(
              target,
              network,
              startQuality.current,
              deviceCapabilities(),
              startAudioLanguage.current,
            ),
          ),
        ),
      )
      .then((start) => {
        if (start._tag === "Refused") {
          if (!closed) setState({ _tag: "Failed", failure: start.failure });
          return;
        }
        const { session } = start;
        if (closed) {
          end(session.id);
          return;
        }
        started = session.id;
        current.current = session.id;
        setState({
          _tag: "Ready",
          session: {
            id: session.id,
            uri: playlist(session),
            startAt:
              session.startAt === undefined ? undefined : DateTime.toEpochMillis(session.startAt),
            rungs: session.rungs,
            startBitrate: startBitrate(session.rungs),
            audioLanguages: session.audioLanguages,
          },
        });
      })
      .catch(() => {
        if (!closed) setState(unexpected);
      });
    return () => {
      closed = true;
      current.current = undefined;
      if (started !== undefined) end(started);
    };
  }, [target, baseUrl, runAction]);

  const update = useCallback(
    (patch: PlaybackSessionUpdate) => {
      const id = current.current;
      if (id === undefined || baseUrl === undefined) return;
      // Not fatal: the stream keeps playing as it was. The same playlist is not swapped in
      // (that would only interrupt playback); another playlist is another conversion
      // (passthrough turns stereo while catching up) and swaps in now.
      runAction(apiActions.updatePlayback(id, patch))
        .then((session) => {
          const uri = resolveServerUrl(baseUrl, session.playlistUrl);
          setState((previous) => {
            if (previous._tag !== "Ready" || previous.session.id !== id) return previous;
            // The same playlist is the same ladder: nothing changes. Another one (stereo while
            // catching up) swaps in with its rungs.
            if (samePlaylist(previous.session.uri, uri)) return previous;
            return { _tag: "Ready", session: swapped(previous.session, uri, session) };
          });
        })
        .catch(() => undefined);
    },
    [runAction, baseUrl],
  );

  const changeQuality = useCallback(
    (next: QualityRequest) => {
      startQuality.current = next;
      const id = current.current;
      if (id === undefined || baseUrl === undefined) return;
      runAction(apiActions.updatePlayback(id, { quality: next }))
        .then((session) => {
          const uri = resolveServerUrl(baseUrl, session.playlistUrl);
          setState((previous) =>
            previous._tag === "Ready" && previous.session.id === id
              ? { _tag: "Ready", session: swapped(previous.session, uri, session) }
              : previous,
          );
        })
        // Not fatal: the stream keeps playing in the quality it had.
        .catch(() => undefined);
    },
    [runAction, baseUrl],
  );

  // Another language: ExoPlayer picks it among the tracks it has; the server sends another
  // playlist only when its delivery changes (a converted sound is the chosen track alone).
  const changeAudioLanguage = useCallback(
    (next: string | null) => {
      startAudioLanguage.current = next;
      const id = current.current;
      if (id === undefined) return;
      update({ audioLanguage: next });
    },
    [update],
  );

  return { state, update, changeQuality, changeAudioLanguage };
};
