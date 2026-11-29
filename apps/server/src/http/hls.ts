/**
 * The HLS routes. They sit outside the JSON API because players cannot send
 * auth headers: every request carries a `token` query parameter signed for its playlist or
 * capture, and segment files are served with byte-range support. A token only opens its window
 * of time, and lives only as long as the sign-in that asked for it: every playlist request
 * checks that the sign-in still holds and its user still sees the channel or recording, and
 * every segment request that the sign-in still holds. Segment access needs no lookup of its own:
 * a segment token opens only its playlist's window, which for live ends a few target durations
 * past the live edge and moves on with every playlist reload. Playlist and segment tokens carry
 * their playback session (`p`), and every request counts as that session's use; live ones also
 * carry the `session` query parameter, and keep that viewer's hold on the capture alive (a viewer
 * that stops fetching is released after the idle timeout).
 *
 * A playback session's URL is its multivariant playlist (`/hls/live/<channel>/ladder-<id>.m3u8`,
 * `hls/master.ts`), which lists one media playlist per rung of its ladder:
 * `/hls/live/<channel>/<rung>.m3u8`, the rung being `original` or a conversion variant
 * (`transcode/`). The rung travels in the media playlist's signed token and on into its segment
 * tokens: a converting rung's segment links serve the converted segment instead of the stored
 * one. Only the rung a player fetches is converted, and its session's picture place follows it;
 * while every place is taken by others, a device that plays the original picture gets the
 * stored picture for a converted rung's segment (with the rung's sound).
 */
import { stat } from "node:fs/promises";
import { Cause, Clock, Effect, Layer, Schedule, Stream } from "effect";
import { HttpPlatform, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { type HlsGrant, Signing } from "../auth/signing.ts";
import { EventBus } from "../events.ts";
import { type FileSlice } from "../hls/segment-input.ts";
import { Hls, insideWindow, parseByteRange, scopes } from "../hls/service.ts";
import { masterPlaylist } from "../hls/master.ts";
import { type HlsTarget, Playback } from "../playback/service.ts";
import { Settings } from "../settings/service.ts";
import { atLiveEdge, conversionKey, liveStream, Transcoder } from "../transcode/service.ts";
import {
  LADDER_PREFIX,
  ORIGINAL_RUNG,
  parseVariant,
  type Variant,
  variantName,
} from "../transcode/variant.ts";

const playlistHeaders = {
  "content-type": "application/vnd.apple.mpegurl",
  // Live and EVENT playlists change every few seconds.
  "cache-control": "no-cache, no-store",
};

const notFound = HttpServerResponse.text("Not found", { status: 404 });
const forbidden = HttpServerResponse.text("Forbidden", { status: 403 });
const unavailable = HttpServerResponse.text("Could not convert this segment", {
  status: 503,
  headers: { "retry-after": "1" },
});

const queryParam = (name: string) =>
  HttpServerRequest.HttpServerRequest.use((request) =>
    Effect.succeed(new URL(request.url, "http://localhost").searchParams.get(name) ?? ""),
  );

/**
 * How long a live playlist request waits for a starting capture's first segment. Acquiring a
 * live session starts ffmpeg, and the first segment lands about one segment length later;
 * players give up after a few quick 404s, so the request holds instead (like an LL-HLS
 * blocking reload) until the segment index stores one, and answers 404 only if none arrives.
 */
const FIRST_SEGMENT_WAIT = "20 seconds";
/** How often a waiting live playlist request tells playback its viewer is still there. */
const KEEP_WATCHING_EVERY = "1 second";

/** How soon converting ahead starts again after its loop failed. */
const CONVERT_AHEAD_RESTART = Schedule.min([
  Schedule.exponential("1 second"),
  Schedule.spaced("1 minute"),
]);

/**
 * Runs `convert` for every channel in `indexed` for as long as the server runs: one failing
 * (the database, a file) is logged and the next goes on, and the loop itself starts again
 * (`restart`) if its stream fails.
 */
export const keepConvertingAhead = (
  indexed: Stream.Stream<string>,
  convert: (channelId: string) => Effect.Effect<void>,
  restart: Schedule.Schedule<unknown> = CONVERT_AHEAD_RESTART,
): Effect.Effect<void> =>
  indexed.pipe(
    Stream.runForEach((channelId) =>
      convert(channelId).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning("Could not convert a live segment ahead", cause).pipe(
                Effect.annotateLogs({ channelId }),
              ),
        ),
      ),
    ),
    Effect.sandbox,
    Effect.tapError((cause) =>
      Effect.logError("Converting live segments ahead stopped; starting it again", cause),
    ),
    Effect.retry({ schedule: restart, while: (cause) => !Cause.hasInterruptsOnly(cause) }),
    Effect.catchCause(() => Effect.void),
  );

const routeParam = (name: string) => Effect.map(HttpRouter.params, (params) => params[name] ?? "");

/** The playlist a route names: a session's ladder (`ladder-…`) or a rung of it. */
const routeVariant = Effect.map(HttpRouter.params, (params) => params["variant"]);

/** Whether a playlist name is a session's multivariant playlist. */
const isLadder = (name: string | undefined): boolean => name?.startsWith(LADDER_PREFIX) === true;

const playlist = (body: string | undefined) =>
  body === undefined ? notFound : HttpServerResponse.text(body, { headers: playlistHeaders });

/**
 * Serves a file, or the slice of one that is the segment (inside a finished recording's file),
 * honouring a single `Range: bytes=` request within it.
 */
const serveFile = (path: string, slice?: FileSlice) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const platform = yield* HttpPlatform.HttpPlatform;
    const info = yield* Effect.promise(() => stat(path).catch(() => undefined));
    if (info === undefined || !info.isFile()) return notFound;
    if (slice !== undefined && slice.offset + slice.bytes > info.size) return notFound;
    const base = slice?.offset ?? 0;
    const size = slice?.bytes ?? info.size;
    const headers = {
      "content-type": "video/mp2t",
      "accept-ranges": "bytes",
      // Segments never change once written; the token in the URL keeps them private.
      "cache-control": "private, max-age=86400, immutable",
    };
    const range = parseByteRange(request.headers["range"], size);
    if (range === "unsatisfiable") {
      return HttpServerResponse.empty({
        status: 416,
        headers: { "content-range": `bytes */${size}` },
      });
    }
    if (range === undefined) {
      return HttpServerResponse.setHeaders(
        yield* Effect.orDie(
          slice === undefined
            ? platform.fileResponse(path)
            : platform.fileResponse(path, { offset: base, bytesToRead: size }),
        ),
        headers,
      );
    }
    const response = yield* Effect.orDie(
      platform.fileResponse(path, {
        status: 206,
        offset: base + range.start,
        bytesToRead: range.end - range.start + 1,
      }),
    );
    return HttpServerResponse.setHeaders(response, {
      ...headers,
      "content-range": `bytes ${range.start}-${range.end}/${size}`,
    });
  });

/** How long a session's "serving the original picture" note outlives its last use. */
const SERVING_ORIGINAL_MILLIS = 10 * 60_000;

/** Registers `/hls/live`, `/hls/recordings`, `/hls/range` and `/hls/seg`. */
export const HlsRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const hls = yield* Hls;
    const signing = yield* Signing;
    const playback = yield* Playback;
    const transcoder = yield* Transcoder;
    const settings = yield* Settings;
    const bus = yield* EventBus;
    /**
     * The rung each session last got the original picture for, and when, so it is logged once.
     * Entries of sessions that went away are dropped after a while (sessions end without telling).
     */
    const servingOriginal = new Map<string, { readonly name: string; readonly at: number }>();

    /**
     * Tells playback that the grant's session (`p`, or a live request's `session` query
     * parameter) is still in use: it is not pruned as idle, and a live one keeps (or takes
     * again) its hold on the capture. Returns the live session id for links.
     */
    const stillWatching = (grant: typeof HlsGrant.Type) =>
      Effect.gen(function* () {
        const query = yield* queryParam("session");
        const liveSession = query === "" ? undefined : query;
        const sessionId = grant.p ?? liveSession;
        if (sessionId !== undefined) yield* playback.touch(sessionId, grant.u);
        return liveSession;
      });

    /** The grant in the request's token if it is valid for `scope`. */
    const verify = (scope: string) =>
      Effect.map(queryParam("token"), (token) => {
        const grant = signing.verifyHls(token);
        return grant !== undefined && grant.s === scope ? grant : undefined;
      });

    /**
     * A playlist's grant: valid for `scope` and for the route's playlist (a ladder or a rung),
     * and its sign-in may still see `target`.
     */
    const authorise = (scope: string, target: HlsTarget) =>
      Effect.gen(function* () {
        const grant = yield* verify(scope);
        if (grant === undefined || grant.x !== (yield* routeVariant)) return undefined;
        return (yield* playback.admits(grant, target)) ? grant : undefined;
      });

    /**
     * The picture variant a converted rung's segment is served as: its own, or, while every
     * picture conversion is in use by others and the device plays the original picture
     * (`grant.o`), the original picture with the rung's sound (`undefined` then means the
     * stored segment as it is).
     */
    const servedVariant = (
      grant: typeof HlsGrant.Type,
      name: string,
      variant: Variant,
      holder: string,
      stream: string,
    ) =>
      Effect.gen(function* () {
        if (variant.video._tag !== "Encode" || grant.o !== true) return { name, variant };
        const { pictureConversions } = yield* settings.playback;
        const key = conversionKey(stream, name);
        if (
          !(yield* transcoder.videoBusy(holder, key, variant.video.encoder, pictureConversions))
        ) {
          servingOriginal.delete(holder);
          return { name, variant };
        }
        const now = yield* Clock.currentTimeMillis;
        if (servingOriginal.get(holder)?.name !== name) {
          for (const [other, entry] of servingOriginal) {
            if (now - entry.at > SERVING_ORIGINAL_MILLIS) servingOriginal.delete(other);
          }
          servingOriginal.set(holder, { name, at: now });
          yield* Effect.logWarning(
            "Every picture conversion is in use; serving the original picture",
          ).pipe(Effect.annotateLogs({ rung: name }));
        }
        const original: Variant = { video: { _tag: "Copy" }, audio: variant.audio };
        const originalName = variantName(original);
        return originalName === undefined ? undefined : { name: originalName, variant: original };
      });

    /**
     * The converted segment for a grant's rung; `undefined` when it cannot be had, `"stored"`
     * when the stored segment is to be served as it is. `live`: the request comes from a live
     * playlist (its session rides along).
     */
    const converted = (
      grant: typeof HlsGrant.Type,
      captureId: string,
      sequence: number,
      segment: {
        readonly input: string;
        readonly runId: string;
        readonly startMs: number;
        readonly durationMs: number;
      },
      live: boolean,
    ) =>
      Effect.gen(function* () {
        const rung = grant.x ?? "";
        const parsed = parseVariant(rung);
        if (parsed === undefined) return undefined;
        // At the live edge everyone watching the channel the same way shares the conversion;
        // anywhere else (a recording, a range, live behind the edge) the session has its own.
        const liveEdgeOf =
          live && grant.c !== undefined && atLiveEdge(segment, yield* Clock.currentTimeMillis)
            ? grant.c
            : undefined;
        // A media playlist's grant carries its session (`p`) and that session's stream (`k`).
        const stream = liveEdgeOf !== undefined ? liveStream(liveEdgeOf) : (grant.k ?? rung);
        const holder = grant.p ?? stream;
        const served = yield* servedVariant(grant, rung, parsed, holder, stream);
        if (served === undefined) {
          // The session fetches the original now: its old rung stops converting ahead.
          yield* transcoder.fetchedStored(holder);
          return "stored" as const;
        }
        const { name, variant } = served;
        const request = {
          name,
          variant,
          captureId,
          sequence,
          file: segment.input,
          lookback: yield* hls.sameRunFile(captureId, sequence - 1, segment.runId),
        };
        const file = yield* transcoder.segment(request, { holder, stream, liveEdgeOf });
        // A picture is slow to convert: the next segment starts while this one is sent.
        const next =
          variant.video._tag === "Encode"
            ? yield* hls.sameRunFile(captureId, sequence + 1, segment.runId)
            : undefined;
        if (next !== undefined) {
          yield* transcoder.warm({
            ...request,
            sequence: sequence + 1,
            file: next,
            lookback: segment.input,
          });
        }
        return file;
      });

    /**
     * Converts a channel's newest segment for every live conversion in use as soon as it is
     * indexed, so converted live playback keeps up with the live edge.
     */
    const convertAhead = (channelId: string) =>
      Effect.gen(function* () {
        const conversions = yield* transcoder.liveInUse(channelId);
        if (conversions.length === 0) return;
        const newest = yield* hls.newestSegment(channelId);
        if (newest === undefined) return;
        const segment = yield* hls.segmentFile(newest.captureId, newest.sequence);
        if (segment === undefined) return;
        const lookback = yield* hls.sameRunFile(
          newest.captureId,
          newest.sequence - 1,
          segment.runId,
        );
        for (const conversion of conversions) {
          yield* transcoder.warm({
            name: conversion.name,
            variant: conversion.variant,
            captureId: newest.captureId,
            sequence: newest.sequence,
            file: segment.input,
            lookback,
          });
        }
      });
    yield* keepConvertingAhead(bus.segmentsIndexed, convertAhead).pipe(Effect.forkScoped);

    /**
     * A session's multivariant playlist: the media playlists of its ladder as it is now (the
     * grant's session, `p`), whatever ladder the URL names (its name only makes players load
     * another URL when an update changes the ladder); decided again from the stored session
     * after a restart. 404 once the session ended or was pruned.
     */
    const master = (grant: typeof HlsGrant.Type) =>
      Effect.gen(function* () {
        if (grant.p === undefined) return notFound;
        const ladder = yield* playback.ladderOf(grant.p, grant.u);
        return playlist(ladder === undefined ? undefined : masterPlaylist(ladder));
      });

    const live = Effect.gen(function* () {
      const channelId = yield* routeParam("channelId");
      const grant = yield* authorise(scopes.live(channelId), { _tag: "Channel", channelId });
      if (grant === undefined) return forbidden;
      if (isLadder(grant.x)) {
        yield* stillWatching(grant);
        return yield* master(grant);
      }
      const attempt = Effect.flatMap(stillWatching(grant), (sessionId) =>
        hls.live(channelId, grant, sessionId),
      );
      // A player waiting for the first segment is watching, so its hold on the capture
      // stays fresh (in memory) while it waits.
      const keepWatching = stillWatching(grant).pipe(
        Effect.repeat(Schedule.spaced(KEEP_WATCHING_EVERY)),
      );
      const body = yield* Effect.scoped(
        Effect.gen(function* () {
          const nextSegment = yield* bus.nextSegment(channelId);
          const first = yield* attempt;
          if (first !== undefined) return first;
          yield* Effect.timeoutOption(
            Effect.raceFirst(nextSegment, keepWatching),
            FIRST_SEGMENT_WAIT,
          );
          return yield* attempt;
        }),
      );
      return playlist(body);
    });

    const recording = Effect.gen(function* () {
      const recordingId = yield* routeParam("recordingId");
      const grant = yield* authorise(scopes.recording(recordingId), {
        _tag: "Recording",
        recordingId,
      });
      if (grant === undefined) return forbidden;
      yield* stillWatching(grant);
      const media = yield* hls.recording(recordingId, grant);
      // A deleted recording has no playlist of any kind, even with a token signed before.
      if (isLadder(grant.x)) return media === undefined ? notFound : yield* master(grant);
      return playlist(media);
    });

    const range = Effect.gen(function* () {
      const channelId = yield* routeParam("channelId");
      const from = Number(yield* queryParam("from"));
      const to = Number(yield* queryParam("to"));
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
        return HttpServerResponse.text("from and to must be epoch milliseconds, from before to", {
          status: 400,
        });
      }
      // The token names its range: another from or to is another (unsigned) scope.
      const grant = yield* authorise(scopes.range(channelId, from, to), {
        _tag: "Channel",
        channelId,
      });
      if (grant === undefined) return forbidden;
      yield* stillWatching(grant);
      if (isLadder(grant.x)) return yield* master(grant);
      return playlist(yield* hls.range(channelId, from, to, grant));
    });

    yield* router.addAll([
      HttpRouter.route("GET", "/hls/live/:channelId/:variant.m3u8", live),
      HttpRouter.route("GET", "/hls/recordings/:recordingId/:variant.m3u8", recording),
      HttpRouter.route("GET", "/hls/range/:channelId/:variant.m3u8", range),
      HttpRouter.route(
        "GET",
        "/hls/seg/:captureId/:sequence.ts",
        Effect.gen(function* () {
          const captureId = yield* routeParam("captureId");
          const grant = yield* verify(scopes.capture(captureId));
          if (grant === undefined || !(yield* playback.signedIn(grant))) return forbidden;
          const sequence = Number(yield* routeParam("sequence"));
          if (!Number.isInteger(sequence) || sequence < 0) return notFound;
          const segment = yield* hls.segmentFile(captureId, sequence);
          if (segment === undefined) return notFound;
          // A segment token opens only the window of the playlist that linked it.
          if (!insideWindow(grant, segment)) return forbidden;
          const liveSession = yield* stillWatching(grant);
          if (grant.x === undefined || grant.x === ORIGINAL_RUNG || isLadder(grant.x)) {
            // Stepped up to the original: a converted rung it fetched stops converting ahead.
            if (grant.p !== undefined) yield* transcoder.fetchedStored(grant.p);
            return yield* serveFile(segment.file, segment.slice);
          }
          const file = yield* converted(
            grant,
            captureId,
            sequence,
            segment,
            liveSession !== undefined,
          );
          if (file === "stored") return yield* serveFile(segment.file, segment.slice);
          // The player retries a segment that could not be converted this time.
          return file === undefined ? unavailable : yield* serveFile(file);
        }),
      ),
    ]);
  }),
);
