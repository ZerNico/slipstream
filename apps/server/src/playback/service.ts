/**
 * Playback: sessions that hand out signed playlist URLs and hold a
 * live viewer's place on a capture, plus resume positions and continue watching per user.
 *
 * Each session decides its adaptive ladder (`decideLadder`) over what ffprobe sees in the stored
 * segments, their measured bitrate, the client's capabilities and the detected hardware, and
 * decides it again when the client updates the session (catch-up speed, quality, audio
 * language). The session hands out its multivariant playlist; the player adapts between the
 * rungs by itself.
 *
 * Playlist tokens live as long as the sign-in that asked for them (no expiry of their own, as
 * with Plex and Jellyfin): a range opens exactly its range, a recording its retained range as it
 * is at each request, live the DVR window. Every playlist request checks again that the sign-in
 * still holds and its user still sees what plays (`admits`). An update answers with a new
 * playlist URL only when its ladder changed (the URL names it, `ladderName`).
 *
 * Sessions are kept in the database (`playback_sessions`: what each was asked to play, under
 * which sign-in) with the open ones cached in memory. One the server does not have in memory (it
 * restarted) is loaded when a player fetches from it or the client updates it, and its ladder
 * decided again from its request, so a player that reloads its multivariant playlist plays on;
 * a live one takes its hold on the capture again. Every playlist and segment request of a
 * session counts as its use; one nobody ended is ended (its picture place and its capture let
 * go) once unused for {@link SESSION_IDLE_MILLIS}, or once its sign-in is gone.
 *
 * Every rung has its own media playlist, named by its conversion variant
 * (`transcode/variant.ts`) or `original`, with its own signed token; a converting rung's
 * segments are converted one by one as players fetch them (`Transcoder`), so only the rung a
 * player plays costs anything. A session whose every rung converts the picture holds a place
 * against the server's limit from the start; while as many sessions convert their picture as
 * the server allows, a new one whose device plays the original picture gets the original alone
 * (`withOriginalVideo`, logged), one that cannot waits for the converter's picture jobs. A
 * session whose ladder includes the original takes a place only when its player switches to a
 * converted rung (the segment routes). A remux-only plan never happens for the stored MPEG-TS
 * segments and plays the original.
 *
 * The decision needs to know what the stream carries; a live session on a channel that was
 * never captured before waits for its first segment, so it does not start on the original
 * and stay there.
 */
import { and, asc, desc, eq, gt, inArray, lte, notInArray, or, sql } from "drizzle-orm";
import { Clock, Context, DateTime, Effect, Layer, Option, Ref, Schedule, Semaphore } from "effect";
import {
  Forbidden,
  InvalidInput,
  NotFound,
  RangeNotCaptured,
  rangeMaxMillis,
  StreamLimitReached,
  type PlaybackProgress,
  type PlaybackSession,
  type PlaybackSessionRequest,
  type PlaybackSessionUpdate,
  type WatchedMarking,
} from "@slipstream/api";
import { probe } from "@slipstream/recorder";
import {
  audioLanguagesOf,
  ChannelId,
  decideLadder,
  type Instant,
  isAnchor,
  markedProgress,
  PlaybackSessionId,
  type PlaybackState,
  qualityRequest,
  qualitySituation,
  sessionQuality,
  type PlaybackRung,
  type PlaybackTarget,
  ProgrammeId,
  RecordingId,
  rungOf,
  softwareOnly,
  SourceId,
  type SourceRate,
  type TimeRange,
  watchingVerdict,
  type TranscodePlan,
  type User,
  UserId,
  withOriginalVideo,
} from "@slipstream/domain";
import { EventBus } from "../events.ts";
import { type MasterEntry } from "../hls/master.ts";
import { conversionKey, liveStream, sessionStream, Transcoder } from "../transcode/service.ts";
import { ladderName, ORIGINAL_RUNG, rungName, variantName } from "../transcode/variant.ts";
import { Auth, type RequestOrigin } from "../auth/service.ts";
import { type HlsGrant, Signing } from "../auth/signing.ts";
import { ServerConfig } from "../config.ts";
import { overlapping } from "../captures/segments.ts";
import { Db } from "../db/client.ts";
import {
  chunks,
  readPlaybackRequest,
  readStreamInfo,
  storePlaybackRequest,
  storeStreamInfo,
  toInstant,
} from "../db/codec.ts";
import {
  captures,
  channels,
  channelStreams,
  playbackSessions,
  playbackStates,
  programmes,
  recordings,
  segments,
  sessions as signIns,
  sources,
  sourceStreams,
} from "../db/schema.ts";
import {
  loadViewer,
  requireChannel,
  seesChannel,
  seesRecording,
  type Viewer,
} from "../household/viewer.ts";
import {
  loadRecording,
  retainedEndSql,
  retainedRange,
  retainedStartSql,
} from "../recordings/store.ts";
import { scopes } from "../hls/service.ts";
import { newId } from "../ids.ts";
import { Recorder } from "../recorder/engine.ts";
import { Settings } from "../settings/service.ts";
import { Hardware } from "../system/hardware.ts";
import { liveChannel, onLiveChannel } from "../channels/lineup.ts";

/** The sign-in a playback request comes from. */
export interface PlaybackClient {
  /** The session row behind the request's credential; playlist tokens live as long as it does. */
  readonly sessionId: string;
  /** The paired device it plays on ("Kitchen Shield"); absent for browsers. */
  readonly deviceName: string | undefined;
  /** Whether the request came from the home network or from away, for the default quality. */
  readonly origin: RequestOrigin;
}

/** What an HLS playlist request is for, as `admits` checks it. */
export type HlsTarget =
  | { readonly _tag: "Channel"; readonly channelId: string }
  | { readonly _tag: "Recording"; readonly recordingId: string };

/** How long a session nobody ended is kept after it was last used. */
export const SESSION_IDLE_MILLIS = 24 * 3_600_000;
/** How far a session's stored last use may lag behind its use in memory (fewer writes). */
const SEEN_WRITE_MILLIS = 10 * 60_000;
/** How long a session id nobody has (ended, unknown) is answered from memory as missing. */
const MISSING_MILLIS = 30_000;
/** How often sessions unused for {@link SESSION_IDLE_MILLIS} are ended. */
const PRUNE_EVERY = "10 minutes";

/** What a session was asked to do, kept so updates can decide again. */
interface OpenSession {
  readonly userId: string;
  /** The sign-in it was created or last updated under (its row dies with it). */
  readonly signInId: string;
  readonly request: PlaybackSessionRequest;
  readonly playlistUrl: string;
  readonly startAt: Instant | undefined;
  readonly createdAt: number;
  /** When it was last created, updated or fetched from, epoch ms. */
  readonly seenAt: number;
  /** The `seenAt` its database row holds (written at most every {@link SEEN_WRITE_MILLIS}). */
  readonly storedSeenAt: number;
  /** The device it plays on ("Kitchen Shield"); absent for browsers. */
  readonly deviceName: string | undefined;
  /** Where the client last asked from: home or away picks the household's default quality. */
  readonly origin: RequestOrigin;
  /** How it is delivered, as last decided. */
  readonly decision: Decision;
  /** Its multivariant playlist's lines: each rung with its signed media playlist URI. */
  readonly ladder: ReadonlyArray<MasterEntry>;
}

/** One rung of a session's ladder and its media playlist's name (`rungName`). */
interface NamedRung {
  readonly name: string;
  readonly rung: PlaybackRung;
}

/** A session's delivery: its ladder, best first, and what the client is told about the stream. */
interface Decision {
  /** Absent while nothing is known about the stream: it then plays the original as it is. */
  readonly rungs?: ReadonlyArray<NamedRung>;
  /**
   * The device plays the original picture: a converted rung's segment comes with it instead
   * while every picture conversion is in use.
   */
  readonly originalPicture?: boolean;
  /** The stream's audio languages when it has more than one (`audioLanguagesOf`). */
  readonly audioLanguages?: readonly string[];
}

/**
 * What the multivariant playlist says of the original before anything is known about the stream
 * (a live channel whose capture has not reported yet): a typical HD broadcast.
 */
const UNKNOWN_RUNG = { bandwidthKbps: 12_000, averageBandwidthKbps: 8000 } as const;

/** How many of the newest segments a live session's measured bitrate (`segmentRate`) reads. */
const RATE_SEGMENTS = 100;

/**
 * The original's bitrate as its segments show it: the average over them and the highest of any
 * one, in kbit/s (`SourceRate`). Segments under a second long (a run's last) are left out, so
 * one tiny segment does not decide the peak; `undefined` without any.
 */
export const segmentRate = (
  rows: ReadonlyArray<{ readonly bytes: number; readonly durationMs: number }>,
): SourceRate | undefined => {
  const usable = rows.filter((row) => row.durationMs >= 1000 && row.bytes > 0);
  if (usable.length === 0) return undefined;
  const bits = usable.reduce((sum, row) => sum + row.bytes * 8, 0);
  const millis = usable.reduce((sum, row) => sum + row.durationMs, 0);
  const average = bits / millis;
  const peak = Math.max(...usable.map((row) => (row.bytes * 8) / row.durationMs));
  return { averageKbps: Math.ceil(average), peakKbps: Math.ceil(Math.max(peak, average)) };
};

/**
 * A rung's plan as the client is told: the stored segments are MPEG-TS already, so a plan that
 * would only repackage them plays them as they are (direct).
 */
const asServed = (plan: TranscodePlan): TranscodePlan =>
  variantName(plan) !== undefined || plan.decision === "direct"
    ? plan
    : {
        ...plan,
        decision: "direct",
        reasons: plan.reasons.filter((reason) => reason !== "containerUnsupported"),
      };

/** How long a new live session waits for the first segment of a channel never captured before. */
const FIRST_SEGMENT_WAIT = "20 seconds";
/** How often it looks for that segment in the index meanwhile. */
const FIRST_SEGMENT_POLL = "500 millis";

/** A live session as the streams overview lists it. */
export interface LiveSession {
  readonly id: string;
  readonly userId: string;
  readonly channelId: string;
  readonly createdAt: number;
  readonly deviceName: string | undefined;
}

/** One source a channel can be watched from, with its stream budget. */
export interface SourceBudget {
  readonly id: string;
  readonly maxStreams: number | null;
  readonly keptForRecordings: number | null;
}

/** Why a new live viewer does or does not fit. */
export type LiveVerdict =
  | { readonly _tag: "ok" }
  | { readonly _tag: "profileLimit" }
  | { readonly _tag: "sourceFull"; readonly sourceId: string | undefined };

/**
 * Whether a new live viewer of `channelId` fits (SPEC 7.9): the profile is under its own limit,
 * and either the channel's capture already runs (viewers share it) or one of its sources has a
 * stream left for watching. `streams` are the running channel captures.
 */
export const liveVerdict = (input: {
  readonly channelId: string;
  readonly sources: ReadonlyArray<SourceBudget>;
  readonly streams: ReadonlyArray<{
    readonly channelId: string;
    readonly sourceId: string | undefined;
    readonly consumers: ReadonlyArray<{ readonly kind: string }>;
  }>;
  readonly profileLimit: number | undefined;
  readonly profileWatching: number;
}): LiveVerdict => {
  const profile = { limit: input.profileLimit, watching: input.profileWatching };
  const none = { keptForRecordings: 0, recording: 0, watching: 0 };
  if (watchingVerdict(none, profile) === "profileLimit") return { _tag: "profileLimit" };
  if (input.streams.some((stream) => stream.channelId === input.channelId)) return { _tag: "ok" };
  if (input.sources.length === 0) return { _tag: "ok" };
  for (const source of input.sources) {
    const onSource = input.streams.filter((stream) => stream.sourceId === source.id);
    const recording = onSource.filter((stream) =>
      stream.consumers.some((consumer) => consumer.kind === "recording"),
    ).length;
    const verdict = watchingVerdict(
      {
        ...(source.maxStreams === null ? {} : { maxStreams: source.maxStreams }),
        keptForRecordings: source.keptForRecordings ?? 0,
        recording,
        watching: onSource.length - recording,
      },
      { watching: 0 },
    );
    if (verdict === "ok") return { _tag: "ok" };
  }
  return { _tag: "sourceFull", sourceId: input.sources[0]?.id };
};

/**
 * The picture conversion a session counts for against the limit (`videoBusy`), the one its
 * segments will convert as: live at the edge is shared by everyone watching the channel the
 * same way; a recording, a range or live started behind the edge (`startsBehindLive`) converts
 * the segments at its own position, so it counts on its own.
 */
export const conversionStream = (
  request: Pick<PlaybackSessionRequest, "source" | "startsBehindLive">,
  sessionId: string,
): string =>
  request.source._tag === "Live" && request.startsBehindLive !== true
    ? liveStream(request.source.channelId)
    : sessionStream(sessionId);

const CONTINUE_LIMIT = 20;
/** How far past the server's clock a range may end: clients' clocks differ a little. */
const RANGE_END_SLACK_MILLIS = 5 * 60_000;

/**
 * Checks a range names a captured stretch: it ends after it starts, spans at most a day, and
 * has ended (a few minutes of clock difference allowed), so a token never opens the future.
 */
const checkRange = (range: TimeRange) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const start = DateTime.toEpochMillis(range.start);
    const end = DateTime.toEpochMillis(range.end);
    const code =
      end <= start
        ? "beforeStart"
        : end - start > rangeMaxMillis
          ? "rangeTooLong"
          : end > now + RANGE_END_SLACK_MILLIS
            ? "notOverYet"
            : undefined;
    if (code !== undefined) {
      return yield* new InvalidInput({ problems: [{ path: "source.range.end", code }] });
    }
  });

const toState = (row: typeof playbackStates.$inferSelect): PlaybackState => ({
  userId: UserId.make(row.userId),
  target:
    row.targetKind === "Recording"
      ? { _tag: "Recording", recordingId: RecordingId.make(row.targetId) }
      : { _tag: "Programme", programmeId: ProgrammeId.make(row.targetId) },
  positionMillis: row.positionMillis,
  watched: row.watched,
  updatedAt: toInstant(row.updatedAt),
});

/** Playback states per insert when marking many recordings (six variables each). */
const MARK_BATCH = 500;

const targetKey = (target: PlaybackTarget) =>
  target._tag === "Recording"
    ? { targetKind: "Recording" as const, targetId: target.recordingId as string }
    : { targetKind: "Programme" as const, targetId: target.programmeId as string };

const makePlayback = Effect.gen(function* () {
  const { write, read } = yield* Db;
  const auth = yield* Auth;
  const signing = yield* Signing;
  const recorder = yield* Recorder;
  const hardware = yield* Hardware;
  const settings = yield* Settings;
  const config = yield* ServerConfig;
  const transcoder = yield* Transcoder;
  const bus = yield* EventBus;
  const sessions = yield* Ref.make(new Map<string, OpenSession>());
  /**
   * One lock per session id while something loads or ends it, so a burst of requests loads a
   * stored session once and a load never brings back a session that was just ended.
   */
  const locks = new Map<string, { readonly lock: Semaphore.Semaphore; users: number }>();
  const locked =
    (sessionId: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const entry = locks.get(sessionId) ?? { lock: Semaphore.makeUnsafe(1), users: 0 };
          entry.users += 1;
          locks.set(sessionId, entry);
          return entry;
        }),
        (entry) => entry.lock.withPermits(1)(effect),
        (entry) =>
          Effect.sync(() => {
            entry.users -= 1;
            if (entry.users === 0) locks.delete(sessionId);
          }),
      );
  /**
   * Session ids found neither in memory nor loadable, until when: a player still fetching for an
   * ended session does not query the database on every segment.
   */
  const missing = new Map<string, number>();

  /** Absolute when a public URL is configured; otherwise a path the client resolves. */
  const link = (path: string) => `${config.publicUrl ?? ""}${path}`;

  const exists = (table: typeof channels | typeof recordings | typeof programmes, id: string) =>
    read
      .select({ id: table.id })
      .from(table)
      .where(eq(table.id, id))
      .pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orDie,
      );

  const liveExists = (channelId: string) =>
    read
      .select({ id: channels.id })
      .from(channels)
      .where(and(eq(channels.id, channelId), liveChannel))
      .pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orDie,
      );

  const recordingRow = (recordingId: string) =>
    read
      .select({
        channelId: recordings.channelId,
        startMs: retainedStartSql,
        endMs: retainedEndSql,
      })
      .from(recordings)
      .where(eq(recordings.id, recordingId))
      .pipe(
        Effect.map((rows) => rows[0]),
        Effect.orDie,
      );

  /** The newest segment of a channel inside `[fromMs, toMs)`, with its capture. */
  const sampleSegment = (channelId: string, fromMs: number, toMs: number) =>
    read
      .select({
        captureId: captures.id,
        directory: captures.directory,
        streamInfo: captures.streamInfo,
        path: segments.path,
      })
      .from(segments)
      .innerJoin(captures, eq(captures.id, segments.captureId))
      .where(overlapping(channelId, fromMs, toMs))
      .orderBy(desc(segments.startMs))
      .limit(1)
      .pipe(
        Effect.map((rows) => rows[0]),
        Effect.orDie,
      );

  /**
   * What the newest capture of a channel that knows it says its stream carries: the recorder
   * stores what ffmpeg reports about its input as a capture starts, before the first segment.
   */
  const latestCaptureInfo = (channelId: string) =>
    read
      .select({ streamInfo: captures.streamInfo })
      .from(captures)
      .where(and(eq(captures.channelId, channelId), sql`${captures.streamInfo} IS NOT NULL`))
      .orderBy(desc(captures.startedAt))
      .limit(1)
      .pipe(
        Effect.map(([row]) =>
          row?.streamInfo === null || row === undefined
            ? undefined
            : readStreamInfo(row.streamInfo),
        ),
        Effect.orDie,
      );

  /**
   * What the stream carries, from the capture's stored probe or by probing one of its segments
   * (stored for next time); for live without a segment yet, what its starting capture reported.
   * `undefined` before anything was captured.
   */
  const streamInfoFor = (source: PlaybackSessionRequest["source"]) =>
    Effect.gen(function* () {
      let sample: Effect.Success<ReturnType<typeof sampleSegment>>;
      switch (source._tag) {
        case "Live":
          sample = yield* sampleSegment(source.channelId, 0, Number.MAX_SAFE_INTEGER);
          if (sample === undefined) return yield* latestCaptureInfo(source.channelId);
          break;
        case "Recording": {
          const row = yield* recordingRow(source.recordingId);
          sample =
            row === undefined
              ? undefined
              : yield* sampleSegment(row.channelId, row.startMs, row.endMs);
          break;
        }
        case "Range":
          sample = yield* sampleSegment(
            source.channelId,
            DateTime.toEpochMillis(source.range.start),
            DateTime.toEpochMillis(source.range.end),
          );
          break;
      }
      if (sample === undefined) return undefined;
      const stored = sample.streamInfo === null ? undefined : readStreamInfo(sample.streamInfo);
      if (stored !== undefined) return stored;
      const probed = yield* probe({ url: `${sample.directory}/${sample.path}` }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not probe a segment", cause).pipe(Effect.as(undefined)),
        ),
      );
      if (probed !== undefined) {
        yield* write
          .update(captures)
          .set({ streamInfo: storeStreamInfo(probed) })
          .where(eq(captures.id, sample.captureId))
          .pipe(Effect.orDie);
      }
      return probed;
    });

  /** The measured bitrate of the stored segments a session plays (`segmentRate`). */
  const sourceRateFor = (source: PlaybackSessionRequest["source"]) =>
    Effect.gen(function* () {
      let window: { channelId: string; fromMs: number; toMs: number } | undefined;
      switch (source._tag) {
        case "Live":
          window = { channelId: source.channelId, fromMs: 0, toMs: Number.MAX_SAFE_INTEGER };
          break;
        case "Recording": {
          const row = yield* recordingRow(source.recordingId);
          window =
            row === undefined
              ? undefined
              : { channelId: row.channelId, fromMs: row.startMs, toMs: row.endMs };
          break;
        }
        case "Range":
          window = {
            channelId: source.channelId,
            fromMs: DateTime.toEpochMillis(source.range.start),
            toMs: DateTime.toEpochMillis(source.range.end),
          };
          break;
      }
      if (window === undefined) return undefined;
      const rows = yield* read
        .select({ bytes: segments.bytes, durationMs: segments.durationMs })
        .from(segments)
        .innerJoin(captures, eq(captures.id, segments.captureId))
        .where(overlapping(window.channelId, window.fromMs, window.toMs))
        .orderBy(desc(segments.startMs))
        .limit(RATE_SEGMENTS)
        .pipe(Effect.orDie);
      return segmentRate(rows);
    });

  /**
   * The quality a session aims for and the network it is judged by: the device's own choice, or
   * for its "Household default" (`Auto`) the household's default where it plays from
   * (`sessionQuality`). Away from home counts as remote, so a household "Automatic" starts lower.
   */
  const qualityFor = (request: PlaybackSessionRequest, origin: RequestOrigin) =>
    Effect.gen(function* () {
      const situation = qualitySituation({ network: request.network, away: origin === "away" });
      const network = situation === "away" ? "remote" : request.network;
      if (request.quality._tag !== "Auto") return { quality: request.quality, network };
      const household = yield* settings.playback;
      const quality = qualityRequest(sessionQuality("auto", household.quality, situation));
      return { quality, network };
    });

  /**
   * What the stream of a new session carries. A live channel never captured before has nothing
   * to tell yet: its capture was just started (`capturing`), so this waits until the capture
   * reports its input or writes its first segment (announced, or found in the index, whichever
   * comes first). Without a capture there is nothing to wait for.
   */
  const firstStreamInfo = (source: PlaybackSessionRequest["source"], capturing: boolean) =>
    source._tag !== "Live" || !capturing
      ? streamInfoFor(source)
      : Effect.scoped(
          Effect.gen(function* () {
            const next = yield* bus.nextSegment(source.channelId);
            const known = yield* streamInfoFor(source);
            if (known !== undefined) return known;
            const indexed = streamInfoFor(source).pipe(
              Effect.repeat({
                until: (info) => info !== undefined,
                schedule: Schedule.spaced(FIRST_SEGMENT_POLL),
              }),
            );
            const found = yield* Effect.timeoutOption(
              Effect.raceFirst(Effect.andThen(next, streamInfoFor(source)), indexed),
              FIRST_SEGMENT_WAIT,
            );
            return Option.getOrUndefined(found);
          }),
        );

  /**
   * How a session on `channelId` is delivered: its ladder (absent while nothing is known about
   * the stream), each rung named by the variant that converts it or `original`. A ladder whose
   * every rung converts the picture holds a place against the server's limit from the start;
   * when none is free, a device that plays the original picture gets it alone.
   */
  const decide = (
    channelId: string | undefined,
    sessionId: string,
    request: PlaybackSessionRequest,
    origin: RequestOrigin,
    stream: Effect.Success<ReturnType<typeof streamInfoFor>>,
  ) =>
    Effect.gen(function* () {
      if (stream === undefined) return {} satisfies Decision;
      const languages = audioLanguagesOf(stream.audio.map((track) => track.language));
      const known: Decision = languages === undefined ? {} : { audioLanguages: languages };
      const sourceRate = yield* sourceRateFor(request.source);
      let rungs = decideLadder({
        stream,
        capabilities: request.capabilities,
        ...(yield* qualityFor(request, origin)),
        playbackRate: request.playbackRate,
        audioLanguage: request.audioLanguage,
        hardware: (yield* hardware.caps) ?? softwareOnly,
        sourceRate,
      });
      const top = rungs[0];
      if (top === undefined) return known;
      const originalPicture = withOriginalVideo(top.plan) !== undefined;
      if (
        top.plan.video._tag === "Encode" &&
        rungs.every((rung) => rung.plan.video._tag === "Encode")
      ) {
        // The player starts on the first rung; a live one is shared with the channel's viewers.
        const key = conversionKey(conversionStream(request, sessionId), rungName(top.plan));
        const { pictureConversions } = yield* settings.playback;
        if (
          yield* transcoder.videoBusy(sessionId, key, top.plan.video.encoder, pictureConversions)
        ) {
          const original = withOriginalVideo(top.plan);
          yield* Effect.logWarning(
            original === undefined
              ? "Every picture conversion is in use; this one waits its turn"
              : "Every picture conversion is in use; serving the original picture",
          ).pipe(Effect.annotateLogs({ reasons: top.plan.reasons.join(",") }));
          if (original !== undefined) rungs = [rungOf(original, stream, sourceRate)];
        } else {
          yield* transcoder.hold(sessionId, key);
        }
      }
      const named = rungs.map((rung) => ({
        name: rungName(rung.plan),
        rung: { ...rung, plan: asServed(rung.plan) },
      }));
      const converting = named.filter((rung) => rung.name !== ORIGINAL_RUNG);
      if (converting.length > 0) {
        yield* Effect.logInfo("Converting playback").pipe(
          Effect.annotateLogs({
            channelId,
            rungs: named.map((rung) => rung.name).join(" "),
            reasons: top.plan.reasons.join(","),
          }),
        );
      }
      return { ...known, rungs: named, originalPicture } satisfies Decision;
    });

  const respond = (id: string, session: OpenSession): PlaybackSession => ({
    id: PlaybackSessionId.make(id),
    playlistUrl: session.playlistUrl,
    ...(session.decision.rungs === undefined
      ? {}
      : { rungs: session.decision.rungs.map((named) => named.rung) }),
    ...(session.startAt === undefined ? {} : { startAt: session.startAt }),
    ...(session.decision.audioLanguages === undefined
      ? {}
      : { audioLanguages: session.decision.audioLanguages }),
  });

  /**
   * Joins or starts the channel's capture for a live session: whether it holds one now. A
   * refusal only gets logged (the next playlist request tries again).
   */
  const holdLive = (channelId: string, sessionId: string) =>
    recorder.acquireLive(ChannelId.make(channelId), sessionId).pipe(
      Effect.as(true),
      Effect.catchTag("RecorderFailed", (error) =>
        Effect.logWarning("No capture for live playback yet").pipe(
          Effect.annotateLogs({ channelId, reason: error.reason }),
          Effect.as(false),
        ),
      ),
    );

  /** The enabled sources a channel's streams come from, in fallback order. */
  const sourcesOf = (channelId: string) =>
    read
      .select({
        id: sources.id,
        maxStreams: sources.maxStreams,
        keptForRecordings: sources.keptForRecordings,
      })
      .from(channelStreams)
      .innerJoin(sourceStreams, eq(sourceStreams.id, channelStreams.sourceStreamId))
      .innerJoin(sources, eq(sources.id, sourceStreams.sourceId))
      .where(and(eq(channelStreams.channelId, channelId), eq(sources.enabled, true)))
      .orderBy(asc(channelStreams.priority))
      .pipe(
        Effect.map((rows) => [...new Map(rows.map((row) => [row.id, row])).values()]),
        Effect.orDie,
      );

  /** Refuses a live session that no stream is left for (SPEC 7.9). */
  const checkStreams = (viewer: Viewer, channelId: string) =>
    Effect.gen(function* () {
      const streams = yield* recorder.streams;
      const held = new Set(
        streams.flatMap((stream) => stream.consumers.map((consumer) => consumer.id)),
      );
      const mine = [...(yield* Ref.get(sessions))].filter(
        ([id, open]) =>
          open.userId === viewer.user.id && open.request.source._tag === "Live" && held.has(id),
      ).length;
      const verdict = liveVerdict({
        channelId,
        sources: yield* sourcesOf(channelId),
        streams,
        profileLimit: viewer.access.maxStreams,
        profileWatching: mine,
      });
      switch (verdict._tag) {
        case "ok":
          return;
        case "profileLimit":
          return yield* new StreamLimitReached({ reason: "profileLimit" });
        case "sourceFull":
          return yield* new StreamLimitReached({
            reason: "sourceFull",
            ...(verdict.sourceId === undefined
              ? {}
              : { sourceId: SourceId.make(verdict.sourceId) }),
          });
      }
    });

  /**
   * The recording if the viewer may see it. An anchor was deleted by a person (its row only
   * holds its chain's search, §3.7), so it is gone for everyone unless `anchors` asks for it.
   */
  const visibleRecording = (
    viewer: Viewer,
    recordingId: string,
    options: { readonly anchors?: boolean } = {},
  ) =>
    Effect.gen(function* () {
      const stored = yield* loadRecording(read, recordingId);
      if (stored === undefined) return undefined;
      if (isAnchor(stored.recording) && options.anchors !== true) return undefined;
      return (yield* seesRecording(read, viewer, stored, config.timeZone)) ? stored : undefined;
    });

  /** The recording; `NotFound` unless the viewer may see it. */
  const requireRecording = (viewer: Viewer, recordingId: string) =>
    Effect.flatMap(visibleRecording(viewer, recordingId), (stored) =>
      stored === undefined
        ? Effect.fail(new NotFound({ entity: "recording", id: recordingId }))
        : Effect.succeed(stored),
    );

  /** Checks the viewer may play `source` now; a recording comes back with its stored row. */
  const requireSource = (viewer: Viewer, source: PlaybackSessionRequest["source"]) =>
    Effect.gen(function* () {
      switch (source._tag) {
        case "Live":
        case "Range":
          if (source._tag === "Range") yield* checkRange(source.range);
          yield* requireChannel(viewer, source.channelId);
          // A removed channel's timeshift still plays; it has nothing live left to watch.
          if (
            !(yield* source._tag === "Live"
              ? liveExists(source.channelId)
              : exists(channels, source.channelId))
          ) {
            return yield* new NotFound({ entity: "channel", id: source.channelId });
          }
          return undefined;
        case "Recording":
          return yield* requireRecording(viewer, source.recordingId);
      }
    });

  /**
   * Refuses a range the timeshift buffer does not hold (`RangeNotCaptured`): it starts before the
   * channel's oldest captured segment (the buffer moved on, or capturing started later), or
   * nothing inside it was captured at all. An empty stream would only play as an endless spinner.
   */
  const requireCaptured = (channelId: string, range: TimeRange) =>
    Effect.gen(function* () {
      const start = DateTime.toEpochMillis(range.start);
      const end = DateTime.toEpochMillis(range.end);
      const [oldest] = yield* read
        .select({ startMs: sql<number | null>`min(${segments.startMs})` })
        .from(segments)
        .innerJoin(captures, eq(captures.id, segments.captureId))
        .where(eq(captures.channelId, channelId))
        .pipe(Effect.orDie);
      const captured =
        oldest?.startMs !== null &&
        oldest?.startMs !== undefined &&
        start >= oldest.startMs &&
        (yield* sampleSegment(channelId, start, end)) !== undefined;
      if (!captured) {
        return yield* new RangeNotCaptured({ channelId: ChannelId.make(channelId), range });
      }
    });

  /**
   * The earliest moment a viewer may play of a channel outside recordings: a collection-limited
   * profile only within the live DVR window (older stretches belong to recordings, which it may
   * only see in its collections); everyone else has no floor.
   */
  const rangeFloor = (viewer: Viewer) =>
    Effect.gen(function* () {
      if (viewer.access.collectionIds === undefined) return undefined;
      const now = yield* Clock.currentTimeMillis;
      return now - (yield* recorder.dvrWindowMs);
    });

  /** The channel a source plays: its own, or the recording's. */
  const channelOf = (
    source: PlaybackSessionRequest["source"],
    stored: Effect.Success<ReturnType<typeof requireSource>>,
  ): string | undefined =>
    source._tag === "Recording" ? stored?.recording.channelId : source.channelId;

  /**
   * The signed playlists of a session on `source`: the multivariant playlist's path (named by
   * its ladder, `ladderName`) and its lines, one media playlist per rung, each with its own
   * token. Live is the DVR window, a recording its retained range at each request, a range the
   * requested range from no earlier than `floor` (see `rangeFloor`). `sessionId` is the playback
   * session (live hold, the ladder, the picture place), `client` the sign-in the tokens die
   * with. A media playlist's token carries its rung (`x`), which its segment tokens carry on.
   */
  const playlistLinks = (
    actor: User,
    source: PlaybackSessionRequest["source"],
    stored: Effect.Success<ReturnType<typeof requireSource>>,
    sessionId: string,
    client: PlaybackClient,
    floor: number | undefined,
    decision: Decision,
  ): { readonly path: string; readonly ladder: ReadonlyArray<MasterEntry> } => {
    const channelId = channelOf(source, stored);
    const rungs: ReadonlyArray<{ name: string; rung: PlaybackRung | typeof UNKNOWN_RUNG }> =
      decision.rungs ?? [{ name: ORIGINAL_RUNG, rung: UNKNOWN_RUNG }];
    const ladder = ladderName(rungs.map((rung) => rung.name));
    let directory: string;
    let query: string;
    let grant: Pick<HlsGrant, "s" | "from" | "to">;
    switch (source._tag) {
      case "Live":
        directory = `/hls/live/${encodeURIComponent(source.channelId)}`;
        // The session id lets the HLS routes tell the recorder this viewer is still watching.
        query = `session=${sessionId}&`;
        grant = { s: scopes.live(source.channelId) };
        break;
      case "Recording":
        // No window: the playlist is the recording's retained range at each request.
        directory = `/hls/recordings/${encodeURIComponent(source.recordingId)}`;
        query = "";
        grant = { s: scopes.recording(source.recordingId) };
        break;
      case "Range": {
        const from = DateTime.toEpochMillis(source.range.start);
        const to = DateTime.toEpochMillis(source.range.end);
        directory = `/hls/range/${encodeURIComponent(source.channelId)}`;
        query = `from=${from}&to=${to}&`;
        // The scope names the range asked for; the window it opens starts no earlier than
        // the floor when the session began or was last updated.
        grant = {
          s: scopes.range(source.channelId, from, to),
          from: Math.min(to, Math.max(from, floor ?? from)),
          to,
        };
        break;
      }
    }
    const sign = (x: string, extra: Partial<HlsGrant> = {}) =>
      signing.signGrant({
        u: actor.id,
        sid: client.sessionId,
        p: sessionId,
        ...grant,
        x,
        ...extra,
      });
    return {
      path: `${directory}/${ladder}.m3u8?${query}token=${sign(ladder)}`,
      ladder: rungs.map(({ name, rung }) => ({
        rung,
        uri: `${encodeURIComponent(name)}.m3u8?${query}token=${sign(name, {
          ...(channelId === undefined ? {} : { c: channelId }),
          k: sessionStream(sessionId),
          ...(decision.originalPicture === true &&
          "plan" in rung &&
          rung.plan.video._tag === "Encode"
            ? { o: true }
            : {}),
        })}`,
      })),
    };
  };

  const createSession = Effect.fn("Playback.createSession")(function* (
    actor: User,
    request: PlaybackSessionRequest,
    client: PlaybackClient,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const viewer = yield* loadViewer(read, actor);
    const { source } = request;
    const stored = yield* requireSource(viewer, source);
    // A collection-limited profile may start over only within the live DVR window; older
    // stretches of a channel belong to recordings, which it may only see in its collections.
    const floor = yield* rangeFloor(viewer);
    if (
      source._tag === "Range" &&
      floor !== undefined &&
      DateTime.toEpochMillis(source.range.start) < floor
    ) {
      return yield* new Forbidden();
    }
    if (source._tag === "Range") yield* requireCaptured(source.channelId, source.range);
    const id = newId();
    // Stored first: a sign-in that ended meanwhile fails here, before anything is held.
    yield* write
      .insert(playbackSessions)
      .values({
        id,
        userId: actor.id,
        signInId: client.sessionId,
        request: storePlaybackRequest(request),
        deviceName: client.deviceName ?? null,
        origin: client.origin,
        createdAt: now,
        seenAt: now,
      })
      .pipe(Effect.orDie);
    // What it holds (a capture, a picture place) is let go again when anything below fails.
    return yield* Effect.onError(
      Effect.gen(function* () {
        let startAt: number | undefined;
        let holding = false;
        switch (source._tag) {
          case "Live":
            yield* checkStreams(viewer, source.channelId);
            holding = yield* holdLive(source.channelId, id);
            break;
          case "Recording": {
            const [resume] = yield* read
              .select()
              .from(playbackStates)
              .where(
                and(
                  eq(playbackStates.userId, actor.id),
                  eq(playbackStates.targetKind, "Recording"),
                  eq(playbackStates.targetId, source.recordingId),
                ),
              )
              .pipe(Effect.orDie);
            const playlistStart = stored === undefined ? undefined : retainedRange(stored).startMs;
            startAt =
              resume !== undefined && !resume.watched && playlistStart !== undefined
                ? playlistStart + resume.positionMillis
                : undefined;
            break;
          }
          case "Range":
            startAt = DateTime.toEpochMillis(source.range.start);
            break;
        }
        const decision = yield* decide(
          channelOf(source, stored),
          id,
          request,
          client.origin,
          yield* firstStreamInfo(source, holding),
        );
        const links = playlistLinks(actor, source, stored, id, client, floor, decision);
        const session: OpenSession = {
          userId: actor.id,
          signInId: client.sessionId,
          request,
          playlistUrl: link(links.path),
          ladder: links.ladder,
          startAt: startAt === undefined ? undefined : toInstant(startAt),
          createdAt: now,
          seenAt: now,
          storedSeenAt: now,
          deviceName: client.deviceName,
          origin: client.origin,
          decision,
        };
        yield* Ref.update(sessions, (map) => new Map(map).set(id, session));
        return respond(id, session);
      }),
      () => close(id),
    );
  });

  /**
   * Loads a stored session the server does not have in memory (it restarted) and decides its
   * ladder again from what it was asked to play, under its sign-in and its user's access as they
   * are now; the ladder may differ from the one decided before. `undefined` when the session is
   * not `userId`'s, was ended or unused for {@link SESSION_IDLE_MILLIS}, its sign-in is gone,
   * what it plays is gone or no longer visible, or its stored request no longer decodes.
   */
  const load = (sessionId: string, userId: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const [row] = yield* read
        .select()
        .from(playbackSessions)
        .where(and(eq(playbackSessions.id, sessionId), eq(playbackSessions.userId, userId)))
        .pipe(Effect.orDie);
      if (row === undefined || now - row.seenAt >= SESSION_IDLE_MILLIS) return undefined;
      const request = readPlaybackRequest(row.request);
      const actor = yield* auth.sessionUser(row.signInId);
      if (request === undefined || actor === undefined || actor.id !== userId) return undefined;
      const viewer = yield* loadViewer(read, actor);
      const { source } = request;
      const found = yield* Effect.option(requireSource(viewer, source));
      if (Option.isNone(found)) return undefined;
      const client: PlaybackClient = {
        sessionId: row.signInId,
        deviceName: row.deviceName ?? undefined,
        origin: row.origin,
      };
      const decision = yield* decide(
        channelOf(source, found.value),
        sessionId,
        request,
        client.origin,
        yield* streamInfoFor(source),
      );
      const links = playlistLinks(
        actor,
        source,
        found.value,
        sessionId,
        client,
        yield* rangeFloor(viewer),
        decision,
      );
      const session: OpenSession = {
        userId,
        signInId: row.signInId,
        request,
        playlistUrl: link(links.path),
        ladder: links.ladder,
        startAt: undefined,
        createdAt: row.createdAt,
        seenAt: row.seenAt,
        storedSeenAt: row.seenAt,
        deviceName: client.deviceName,
        origin: client.origin,
        decision,
      };
      yield* Ref.update(sessions, (map) => new Map(map).set(sessionId, session));
      yield* Effect.logInfo("Loaded a stored playback session").pipe(
        Effect.annotateLogs({ sessionId, source: source._tag }),
      );
      return session;
    });

  /** `userId`'s session: from memory, or loaded from the database (`load`); else `undefined`. */
  const sessionOf = (sessionId: string, userId: string) =>
    Effect.gen(function* () {
      const cached = (yield* Ref.get(sessions)).get(sessionId);
      if (cached !== undefined) return cached.userId === userId ? cached : undefined;
      const now = yield* Clock.currentTimeMillis;
      if ((missing.get(`${userId}/${sessionId}`) ?? 0) > now) return undefined;
      return yield* locked(sessionId)(
        Effect.gen(function* () {
          const loaded = (yield* Ref.get(sessions)).get(sessionId);
          if (loaded !== undefined) return loaded.userId === userId ? loaded : undefined;
          const found = yield* load(sessionId, userId);
          if (found === undefined) {
            for (const [key, until] of missing) if (until <= now) missing.delete(key);
            missing.set(`${userId}/${sessionId}`, now + MISSING_MILLIS);
          }
          return found;
        }),
      );
    });

  const ownSession = (actor: User, sessionId: string) =>
    Effect.gen(function* () {
      const session = yield* sessionOf(sessionId, actor.id);
      if (session === undefined) {
        return yield* new NotFound({ entity: "playbackSession", id: sessionId });
      }
      return session;
    });

  /**
   * A player fetched something for a session (`userId` is whom its HLS token was signed for): it
   * counts as used, so it is not ended as idle. A live session keeps its capture; one the
   * recorder let go while nobody fetched (app in the background, laptop asleep, a restart) holds
   * it again, since the viewer is back. Unknown sessions and other users' sessions are ignored.
   */
  const touch = (sessionId: string, userId: string) =>
    Effect.gen(function* () {
      const session = yield* sessionOf(sessionId, userId);
      if (session === undefined) return;
      const seenAt = yield* Clock.currentTimeMillis;
      const store = seenAt - session.storedSeenAt >= SEEN_WRITE_MILLIS;
      yield* Ref.update(sessions, (map) => {
        const current = map.get(sessionId);
        return current === undefined
          ? map
          : new Map(map).set(sessionId, {
              ...current,
              seenAt,
              ...(store ? { storedSeenAt: seenAt } : {}),
            });
      });
      if (store) {
        yield* write
          .update(playbackSessions)
          .set({ seenAt })
          .where(eq(playbackSessions.id, sessionId))
          .pipe(Effect.orDie);
      }
      const source = session.request.source;
      if (source._tag !== "Live") return;
      if (yield* recorder.touchLive(sessionId)) return;
      yield* holdLive(source.channelId, sessionId);
    });

  /**
   * Applies an update: access is checked again and the answer carries the playlist URL of the
   * delivery decided now (the same one when nothing about it changed).
   */
  const updateSession = (
    actor: User,
    sessionId: string,
    update: PlaybackSessionUpdate,
    client: PlaybackClient,
  ) =>
    Effect.gen(function* () {
      const session = yield* ownSession(actor, sessionId);
      const viewer = yield* loadViewer(read, actor);
      const { source } = session.request;
      const stored = yield* requireSource(viewer, source);
      const floor = yield* rangeFloor(viewer);
      const { audioLanguage, ...changes } = update;
      const { audioLanguage: previous, ...kept } = session.request;
      // `null` asks for the first track again; absent keeps the language asked for before.
      const language = audioLanguage === undefined ? previous : (audioLanguage ?? undefined);
      const request: PlaybackSessionRequest = {
        ...kept,
        ...changes,
        ...(language === undefined ? {} : { audioLanguage: language }),
      };
      const decision = yield* decide(
        channelOf(source, stored),
        sessionId,
        request,
        client.origin,
        yield* streamInfoFor(source),
      );
      const links = playlistLinks(actor, source, stored, sessionId, client, floor, decision);
      const now = yield* Clock.currentTimeMillis;
      const next: OpenSession = {
        ...session,
        signInId: client.sessionId,
        request,
        origin: client.origin,
        playlistUrl: link(links.path),
        ladder: links.ladder,
        seenAt: now,
        storedSeenAt: now,
        decision,
      };
      const updated = yield* write
        .update(playbackSessions)
        .set({
          signInId: client.sessionId,
          request: storePlaybackRequest(request),
          origin: client.origin,
          seenAt: now,
        })
        .where(eq(playbackSessions.id, sessionId))
        .returning({ id: playbackSessions.id })
        .pipe(Effect.orDie);
      // Ended meanwhile (its sign-in went, someone stopped it): it stays ended.
      const open =
        updated.length > 0 &&
        (yield* Ref.modify(sessions, (map) =>
          map.has(sessionId)
            ? ([true, new Map(map).set(sessionId, next)] as const)
            : ([false, map] as const),
        ));
      if (!open) {
        yield* close(sessionId);
        return yield* new NotFound({ entity: "playbackSession", id: sessionId });
      }
      yield* touch(sessionId, actor.id);
      return respond(sessionId, next);
    });

  /** Ends a session: forgets it, deletes its row, and lets go of its capture and picture place. */
  const close = (sessionId: string) =>
    locked(sessionId)(
      Effect.gen(function* () {
        const session = yield* Ref.modify(sessions, (map) => {
          const open = map.get(sessionId);
          if (open === undefined) return [undefined, map] as const;
          const next = new Map(map);
          next.delete(sessionId);
          return [open, next] as const;
        });
        yield* write
          .delete(playbackSessions)
          .where(eq(playbackSessions.id, sessionId))
          .pipe(Effect.orDie);
        yield* transcoder.release(sessionId);
        if (session?.request.source._tag === "Live") yield* recorder.releaseLive(sessionId);
      }),
    );

  const endSession = (actor: User, sessionId: string) =>
    Effect.flatMap(ownSession(actor, sessionId), () => close(sessionId));

  /**
   * Ends the sessions nobody used for {@link SESSION_IDLE_MILLIS} (closed without saying so: a
   * crashed app, a tab closed while offline) and those whose sign-in is gone or expired, in
   * memory and stored, so their capture holds and picture places are let go too.
   */
  const prune = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const cutoff = now - SESSION_IDLE_MILLIS;
    const open = [...(yield* Ref.get(sessions))];
    const idle = open.filter(([, session]) => session.seenAt <= cutoff).map(([id]) => id);
    // Used since in memory, though its row was written a little earlier (`SEEN_WRITE_MILLIS`).
    const fresh = open.filter(([, session]) => session.seenAt > cutoff).map(([id]) => id);
    const signedOut = sql`NOT EXISTS (SELECT 1 FROM sessions WHERE sessions.id = ${playbackSessions.signInId} AND sessions.expires_at > ${now})`;
    const stored = yield* write
      .delete(playbackSessions)
      .where(
        or(
          and(
            lte(playbackSessions.seenAt, cutoff),
            fresh.length === 0 ? undefined : notInArray(playbackSessions.id, fresh),
          ),
          signedOut,
        ),
      )
      .returning({ id: playbackSessions.id })
      .pipe(Effect.orDie);
    // Sessions in memory whose sign-in ended (a logout deletes their row with it).
    const used = [...new Set(open.map(([, session]) => session.signInId))];
    const valid =
      used.length === 0
        ? new Set<string>()
        : new Set(
            (yield* read
              .select({ id: signIns.id })
              .from(signIns)
              .where(and(inArray(signIns.id, used), gt(signIns.expiresAt, now)))
              .pipe(Effect.orDie)).map((row) => row.id),
          );
    const gone = open.filter(([, session]) => !valid.has(session.signInId)).map(([id]) => id);
    const ended = new Set([...idle, ...gone, ...stored.map((row) => row.id)]);
    for (const sessionId of ended) yield* close(sessionId);
    if (ended.size > 0) {
      yield* Effect.logInfo("Ended unused playback sessions").pipe(
        Effect.annotateLogs({ count: ended.size }),
      );
    }
  });
  yield* prune.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not end unused playback sessions", cause),
    ),
    Effect.repeat(Schedule.spaced(PRUNE_EVERY)),
    Effect.forkScoped,
  );

  /** Live sessions still kept, for the streams overview (it shows those the recorder holds). */
  const liveSessions = Effect.gen(function* () {
    return [...(yield* Ref.get(sessions))].flatMap(([id, open]): Array<LiveSession> =>
      open.request.source._tag === "Live"
        ? [
            {
              id,
              userId: open.userId,
              channelId: open.request.source.channelId,
              createdAt: open.createdAt,
              deviceName: open.deviceName,
            },
          ]
        : [],
    );
  });

  /**
   * Ends someone's live session ("Stop arte on Kitchen Shield"); the caller checked who may.
   * Returns `false` for a session that is not live or does not exist.
   */
  const stopLive = (sessionId: string) =>
    Effect.gen(function* () {
      const session = (yield* Ref.get(sessions)).get(sessionId);
      if (session === undefined || session.request.source._tag !== "Live") return false;
      yield* close(sessionId);
      return true;
    });

  /**
   * Checks the viewer may keep a position on `target`: a recording it sees, or a programme on
   * a channel it sees. Anything else is `NotFound`, like it does not exist.
   */
  const requireTarget = (viewer: Viewer, target: PlaybackTarget) =>
    Effect.gen(function* () {
      if (target._tag === "Recording") {
        yield* requireRecording(viewer, target.recordingId);
        return;
      }
      // A guide entry airs on every channel that carries its guide channel.
      const rows = yield* read
        .select({ channelId: channels.id })
        .from(programmes)
        .innerJoin(channels, onLiveChannel(programmes.guideChannelId))
        .where(eq(programmes.id, target.programmeId))
        .pipe(Effect.orDie);
      if (!rows.some((row) => seesChannel(viewer, row.channelId))) {
        return yield* new NotFound({ entity: "programme", id: target.programmeId });
      }
    });

  const state = (actor: User, recordingId: string) =>
    Effect.gen(function* () {
      const viewer = yield* loadViewer(read, actor);
      yield* requireRecording(viewer, recordingId);
      const [row] = yield* read
        .select()
        .from(playbackStates)
        .where(
          and(
            eq(playbackStates.userId, actor.id),
            eq(playbackStates.targetKind, "Recording"),
            eq(playbackStates.targetId, recordingId),
          ),
        )
        .pipe(Effect.orDie);
      if (row !== undefined) return toState(row);
      return {
        userId: actor.id,
        target: { _tag: "Recording", recordingId: RecordingId.make(recordingId) },
        positionMillis: 0,
        watched: false,
        updatedAt: toInstant(yield* Clock.currentTimeMillis),
      } satisfies PlaybackState;
    });

  const saveState = (actor: User, progress: PlaybackProgress) =>
    Effect.gen(function* () {
      yield* requireTarget(yield* loadViewer(read, actor), progress.target);
      const key = targetKey(progress.target);
      const row = {
        userId: actor.id,
        ...key,
        positionMillis: progress.positionMillis,
        watched: progress.watched,
        updatedAt: yield* Clock.currentTimeMillis,
      };
      yield* write
        .insert(playbackStates)
        .values(row)
        .onConflictDoUpdate({
          target: [playbackStates.userId, playbackStates.targetKind, playbackStates.targetId],
          set: {
            positionMillis: row.positionMillis,
            watched: row.watched,
            updatedAt: row.updatedAt,
          },
        })
        .pipe(Effect.orDie);
      return toState(row);
    });

  /**
   * Marks recordings watched or unwatched, each from the start, in one transaction; `NotFound`
   * for any the viewer does not see, before anything is written.
   */
  const markRecordings = (actor: User, marking: WatchedMarking) =>
    Effect.gen(function* () {
      const viewer = yield* loadViewer(read, actor);
      const recordingIds = [...new Set(marking.recordingIds)];
      for (const recordingId of recordingIds) yield* requireRecording(viewer, recordingId);
      if (recordingIds.length === 0) return;
      const { positionMillis, watched } = markedProgress(marking.watched ? "watched" : "unwatched");
      const updatedAt = yield* Clock.currentTimeMillis;
      yield* write
        .transaction((tx) =>
          Effect.gen(function* () {
            for (const batch of chunks(recordingIds, MARK_BATCH)) {
              yield* tx
                .insert(playbackStates)
                .values(
                  batch.map((recordingId) => ({
                    userId: actor.id,
                    targetKind: "Recording" as const,
                    targetId: recordingId,
                    positionMillis,
                    watched,
                    updatedAt,
                  })),
                )
                .onConflictDoUpdate({
                  target: [
                    playbackStates.userId,
                    playbackStates.targetKind,
                    playbackStates.targetId,
                  ],
                  set: { positionMillis, watched, updatedAt },
                });
            }
          }),
        )
        .pipe(Effect.orDie);
    });

  const continueWatching = (actor: User) =>
    read
      .select()
      .from(playbackStates)
      .where(
        and(
          eq(playbackStates.userId, actor.id),
          eq(playbackStates.watched, false),
          gt(playbackStates.positionMillis, 0),
        ),
      )
      .orderBy(desc(playbackStates.updatedAt))
      .limit(CONTINUE_LIMIT)
      .pipe(
        Effect.map((rows) => rows.map(toState)),
        Effect.orDie,
      );

  /**
   * Whether an HLS grant still holds for a playlist request: the sign-in it was issued under is
   * still there (not signed out, expired or a revoked device), its user still exists, and still
   * sees the channel or recording.
   */
  const admits = (grant: HlsGrant, target: HlsTarget) =>
    Effect.gen(function* () {
      const user = yield* signedInAs(grant);
      if (user === undefined) return false;
      const viewer = yield* loadViewer(read, user);
      switch (target._tag) {
        case "Channel":
          return seesChannel(viewer, target.channelId);
        // The grant of a recording deleted since still holds: its playlist answers NotFound.
        case "Recording":
          return (
            (yield* visibleRecording(viewer, target.recordingId, { anchors: true })) !== undefined
          );
      }
    });

  /** The user a grant's sign-in still signs in, if it is the grant's user. */
  const signedInAs = (grant: HlsGrant) =>
    Effect.gen(function* () {
      const user = yield* auth.sessionUser(grant.sid);
      return user !== undefined && user.id === grant.u ? user : undefined;
    });

  /**
   * The lines of a session's multivariant playlist as it is now, for the user its grant was
   * signed for (loaded and decided again when the server does not have it in memory);
   * `undefined` for a session that ended or is someone else's.
   */
  const ladderOf = (sessionId: string, userId: string) =>
    Effect.map(sessionOf(sessionId, userId), (session) => session?.ladder);

  return {
    createSession,
    updateSession,
    ladderOf,
    admits,
    /** Whether a grant's sign-in still holds (checked for every segment). */
    signedIn: (grant: HlsGrant) => Effect.map(signedInAs(grant), (user) => user !== undefined),
    endSession,
    touch,
    /** Ends unused sessions now (it also runs every ten minutes). */
    prune,
    state,
    saveState,
    markRecordings,
    continueWatching,
    liveSessions,
    stopLive,
  };
});

/** Playback sessions and positions. */
export class Playback extends Context.Service<Playback, Effect.Success<typeof makePlayback>>()(
  "@slipstream/server/Playback",
) {
  static readonly layer = Layer.effect(Playback, makePlayback);
}
