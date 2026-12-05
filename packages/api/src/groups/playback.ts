import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import {
  Instant,
  MediaCapabilities,
  NetworkKind,
  PlaybackSessionId,
  PlaybackSource,
  PlaybackRung,
  PlaybackState,
  PlaybackTarget,
  QualityRequest,
  RecordingId,
} from "@slipstream/domain";
import {
  Forbidden,
  InvalidInput,
  NotFound,
  RangeNotCaptured,
  StreamLimitReached,
} from "../errors.ts";
import { Authentication } from "../security.ts";

/** What to play: live, a recording or a captured range. Defined in the domain. */
export { PlaybackSource } from "@slipstream/domain";

const PlaybackRate = Schema.Finite.check(Schema.isBetween({ minimum: 0.25, maximum: 4 }));
/** A language code (ISO 639-1 or 639-2, any case). */
const AudioLanguage = Schema.String.check(Schema.isMinLength(1));

/** A client asks to play something and says what it can decode. */
export const PlaybackSessionRequest = Schema.Struct({
  source: PlaybackSource,
  capabilities: MediaCapabilities,
  /**
   * The device's quality. `Auto` is its "Household default": the server takes the household's
   * default for home, away (judged from the client's address) or mobile data (`sessionQuality`).
   */
  quality: QualityRequest,
  network: Schema.optionalKey(NetworkKind),
  /** Playback speed; above 1 while catching up (surround passthrough then turns stereo). */
  playbackRate: Schema.optionalKey(PlaybackRate),
  /**
   * Preferred audio language, in any spelling of ISO 639-1 or 639-2 ("de", "deu", "ger"); absent
   * for the stream's first track. A player that switches tracks itself (`audioTrackSelection`) gets
   * every track and picks this one; another gets this one alone when it is not the first.
   */
  audioLanguage: Schema.optionalKey(AudioLanguage),
  /**
   * A live session the player starts behind the live edge (from the start of the rewind buffer,
   * a resume position): its picture conversion is its own rather than shared with the channel's
   * live viewers, and counts so against the server's limit.
   */
  startsBehindLive: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "PlaybackSessionRequest" });
export type PlaybackSessionRequest = typeof PlaybackSessionRequest.Type;

/**
 * Changes during a session: catch-up speed, a picked quality, another audio language. The
 * answer's playlist URL is the ladder decided for them; a player loads it only when it differs
 * from the one it plays. Bandwidth is not reported: the player adapts between the ladder's
 * rungs itself.
 */
export const PlaybackSessionUpdate = Schema.Struct({
  quality: Schema.optionalKey(QualityRequest),
  network: Schema.optionalKey(NetworkKind),
  playbackRate: Schema.optionalKey(PlaybackRate),
  /** Another preferred audio language; `null` for the stream's first track again. */
  audioLanguage: Schema.optionalKey(Schema.NullOr(AudioLanguage)),
}).annotate({ identifier: "PlaybackSessionUpdate" });
export type PlaybackSessionUpdate = typeof PlaybackSessionUpdate.Type;

/** The server's answer: the playlist to load and how it will be delivered. */
export const PlaybackSession = Schema.Struct({
  id: PlaybackSessionId,
  /**
   * The multivariant HLS playlist (one `EXT-X-STREAM-INF` per rung of `rungs`), carrying a signed
   * token (players do not send auth headers); each media playlist in it carries its own. The
   * token opens only what the session plays (a range exactly its range, a recording its retained
   * range, live the DVR window) and ends with the sign-in that asked for it; it has no expiry of
   * its own, so a player keeps it for as long as it plays. Its path names the ladder, so another
   * ladder (another quality, speed or audio language) is another URL.
   */
  playlistUrl: Schema.String,
  /**
   * The session's adaptive ladder, best first, as the playlist lists it (`decideLadder` in the
   * domain): each rung's delivery plan (for the player overlay, "720p · converted because:
   * bandwidth"), bandwidth, picture and codecs. Players start on the first and adapt; a player
   * finds the rung it plays by its variant's bandwidth (`rungPlaying`). Absent while nothing is
   * known about the stream (it then plays as it is).
   */
  rungs: Schema.optionalKey(Schema.Array(PlaybackRung)),
  /** Where playback should start: the resume position, or the programme start for start over. */
  startAt: Schema.optionalKey(Instant),
  /**
   * The languages of the stream's audio tracks (ISO 639-1 where there is one, `languageKey`),
   * in stream order, when it has more than one; a player offers the audio language only then.
   */
  audioLanguages: Schema.optionalKey(Schema.Array(Schema.String)),
}).annotate({ identifier: "PlaybackSession" });
export type PlaybackSession = typeof PlaybackSession.Type;

/** A client reports its position. */
export const PlaybackProgress = Schema.Struct({
  target: PlaybackTarget,
  positionMillis: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  watched: Schema.Boolean,
}).annotate({ identifier: "PlaybackProgress" });
export type PlaybackProgress = typeof PlaybackProgress.Type;

/**
 * Marks recordings watched or unwatched at once ("Mark all as watched" on a group): each from
 * the start (`markedProgress` in the domain), so unwatched ones are "New" again.
 */
export const WatchedMarking = Schema.Struct({
  recordingIds: Schema.Array(RecordingId),
  watched: Schema.Boolean,
}).annotate({ identifier: "WatchedMarking" });
export type WatchedMarking = typeof WatchedMarking.Type;

/**
 * Playback: sessions with their adaptive ladder (`decideLadder` in the domain), decided again
 * when the speed, quality or audio language changes, plus resume positions and continue watching. A live or
 * range session that needs a stream no source can give answers `StreamLimitReached`; a range the
 * timeshift buffer no longer holds answers `RangeNotCaptured`. A collection-limited profile may
 * start a range only within the live DVR window (`Forbidden`).
 */
export class PlaybackGroup extends HttpApiGroup.make("playback")
  .add(
    HttpApiEndpoint.post("createSession", "/sessions", {
      payload: PlaybackSessionRequest,
      success: PlaybackSession,
      error: [NotFound, InvalidInput, StreamLimitReached, Forbidden, RangeNotCaptured],
    }),
    HttpApiEndpoint.patch("updateSession", "/sessions/:playbackSessionId", {
      params: { playbackSessionId: PlaybackSessionId },
      payload: PlaybackSessionUpdate,
      success: PlaybackSession,
      error: [NotFound, InvalidInput],
    }),
    HttpApiEndpoint.delete("endSession", "/sessions/:playbackSessionId", {
      params: { playbackSessionId: PlaybackSessionId },
      error: NotFound,
    }),
    HttpApiEndpoint.get("state", "/state/recordings/:recordingId", {
      params: { recordingId: RecordingId },
      success: PlaybackState,
      error: NotFound,
    }),
    HttpApiEndpoint.put("saveState", "/state", {
      payload: PlaybackProgress,
      success: PlaybackState,
      error: [NotFound, InvalidInput],
    }),
    /**
     * Stores `WatchedMarking` for every recording in one go; a recording the viewer does not see
     * fails the whole request with `NotFound` and nothing changes.
     */
    HttpApiEndpoint.put("markRecordings", "/state/recordings", {
      payload: WatchedMarking,
      error: NotFound,
    }),
    HttpApiEndpoint.get("continueWatching", "/continue", {
      success: Schema.Array(PlaybackState),
    }),
  )
  .middleware(Authentication)
  .prefix("/playback")
  .annotateMerge(OpenApi.annotations({ title: "Playback" })) {}
