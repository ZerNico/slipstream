/**
 * Playback conversion: converts stored segments for a variant on request (`args.ts`
 * says how, per segment), shares the work between viewers, caches it briefly and bounds how
 * much converting runs at once.
 *
 * - **Shared.** A converted segment is keyed by its source segment (capture and sequence) and
 *   the variant (the output profile: video copy or codec, size, bitrate, deinterlacing; audio
 *   copy or AAC with its track, channels and bitrate). Everyone who needs the same key gets the
 *   same file: from the cache, or by waiting for the one ffmpeg already converting it
 *   (single flight). Two viewers of one channel in the same variant therefore cost one
 *   conversion; another variant is another conversion.
 * - **Stops when nobody waits.** A job runs in the service's scope and counts the requests
 *   waiting for it; when the last one goes away (the player moved on, closed, seeked), the job
 *   is interrupted and its ffmpeg killed. Only the one-segment look-ahead (`warm`) runs to the
 *   end without a waiter. Shutdown kills every ffmpeg.
 * - **Cache.** `<data>/transcode/<variant>/<capture>/<sequence>.ts`, written under a temporary
 *   name and renamed when complete. A sweep deletes converted segments older than
 *   {@link CACHE_TTL_MILLIS}, those whose source segment is gone (retention or the disk guard
 *   purged it), and the oldest beyond {@link CACHE_MAX_BYTES}; startup deletes all of it.
 * - **Ahead.** A picture segment is slow to convert, so serving one starts the next one of the
 *   same rung. Live conversions in use at the live edge are also converted as each new segment
 *   is indexed (`liveInUse`, driven by the segment routes), so the converted live edge keeps up
 *   with the original's. Only the rung a session fetches now counts: a session at the live edge
 *   (someone fetched a segment there, {@link atLiveEdge}, within
 *   {@link LIVE_AHEAD_IDLE_MILLIS}) keeps its current rung converting ahead, and switching rungs
 *   or falling behind the edge stops its old rung's at once (unless another session still
 *   fetches it). Converting ahead never queues for a job slot: it runs on a free one or not at
 *   all, so it never holds up a segment someone waits for.
 * - **Bounded.** Audio jobs (cheap) run up to one per core. How many distinct picture
 *   conversions may be in use at once is the server's "Simultaneous picture conversions"
 *   setting (`pictureConversionCount` in the domain, `videoBusy`). Each playback session holds
 *   at most one place: the conversion of the rung it fetched last (`hold`), so a player that
 *   switches rungs moves its place instead of taking a second one. What converts the same
 *   segments counts once (everyone watching a channel live at its edge on the same rung,
 *   `liveStream`), any other session on its own (`sessionStream`: a recording, a range, live
 *   behind the edge). A place counts for {@link VIDEO_IDLE_MILLIS} after the session last
 *   fetched (then it is let go), or until it ends (`release`). Over the limit, a device that
 *   plays the original picture gets it (the segment routes and `withOriginalVideo` in the
 *   domain); one that cannot waits for a picture job. Picture jobs run per encoder kind up to as many at a time as the
 *   setting allows conversions; with no limit up to {@link UNLIMITED_HARDWARE_JOBS} on a
 *   hardware encoder (beyond what any GPU encodes in real time) or one per core in software, so
 *   a busy server slows every conversion down a little instead of starting an unbounded number
 *   of ffmpegs.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, rmdir, stat, unlink } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Ref,
  Schedule,
  Semaphore,
} from "effect";
import {
  defaultPictureConversionLimit,
  type Encoder,
  type PictureConversionLimit,
  pictureConversionCount,
} from "@slipstream/domain";
import { FfmpegRunner } from "@slipstream/recorder";
import { ServerConfig } from "../config.ts";
import { inputFile } from "../hls/segment-input.ts";
import { parseSegmentProbe, probeArgs, segmentArgs } from "./args.ts";
import type { Variant } from "./variant.ts";

/** How long a converted segment stays cached after it was written. */
export const CACHE_TTL_MILLIS = 10 * 60_000;
/** The most converted segments may take on disk; the oldest go first. */
export const CACHE_MAX_BYTES = 4 * 1024 ** 3;
/** How often the cache is swept. */
const SWEEP_EVERY = Duration.minutes(1);
/** A picture conversion counts as in use this long after its last segment was asked for. */
export const VIDEO_IDLE_MILLIS = 45_000;
/** A live conversion is converted ahead while someone fetched from it this recently. */
export const LIVE_AHEAD_IDLE_MILLIS = 30_000;
/** A segment counts as at the live edge when it ended at most this long ago (or six segments). */
export const LIVE_EDGE_MILLIS = 30_000;
/** An empty cache directory this young may be about to receive a conversion: the sweep keeps it. */
const DIRECTORY_GRACE_MILLIS = 60_000;
/** A segment job that takes longer than this is killed. */
const JOB_TIMEOUT = Duration.minutes(2);

/** Picture jobs at a time on a hardware encoder when the setting sets no limit. */
export const UNLIMITED_HARDWARE_JOBS = 16;

/**
 * How many picture jobs of `encoder` run at a time under the setting: as many as conversions
 * may be in use, or with no limit {@link UNLIMITED_HARDWARE_JOBS} on hardware and one per core
 * in software.
 */
export const pictureJobSlots = (
  limit: PictureConversionLimit,
  encoder: Encoder,
  cores: number,
): number =>
  pictureConversionCount(limit, encoder, cores) ??
  (encoder === "software" ? Math.max(1, cores) : UNLIMITED_HARDWARE_JOBS);

/** One segment to convert, as the segment route found it in the index. */
export interface SegmentRequest {
  /** The variant's name (`variantName`), and what it stands for. */
  readonly name: string;
  readonly variant: Variant;
  readonly captureId: string;
  readonly sequence: number;
  /**
   * What ffmpeg opens for the stored segment: its file in the cache, or its slice of a finished
   * recording's file (`ffmpegInput`).
   */
  readonly file: string;
  /** The previous segment of the same run, for warm-up and open GOPs; an ffmpeg input too. */
  readonly lookback?: string | undefined;
}

/** A conversion running for one key, and how many requests wait for it. */
interface Job {
  /** The converted file it writes. */
  readonly output: string;
  readonly done: Deferred.Deferred<string | undefined>;
  fiber: Fiber.Fiber<unknown> | undefined;
  waiters: number;
  /**
   * A look-ahead on a free job slot: it runs to the end even when nobody waits. A job that
   * queues for a slot never is: it stops when its last waiter leaves.
   */
  pinned: boolean;
  /** A look-ahead that found no free job slot and gave up: a waiter converts afresh. */
  skipped: boolean;
}

/** Whether a variant converts the picture. */
const convertsVideo = (variant: Variant): boolean => variant.video._tag === "Encode";

/** The picture conversion everyone watching `channelId` live at its edge shares. */
export const liveStream = (channelId: string): string => `live:${channelId}`;
/**
 * The picture conversion of one playback session on its own: a recording or a range (each
 * viewer at their own position), or live played behind the edge.
 */
export const sessionStream = (sessionId: string): string => `session:${sessionId}`;

/** The key of a picture conversion in use: what it converts (`liveStream`, `sessionStream`) and how. */
export const conversionKey = (stream: string, variant: string): string => `${stream}/${variant}`;

/**
 * Whether a segment is at the live edge: it ended at most {@link LIVE_EDGE_MILLIS} (or six
 * segment lengths) before `now`. Players sit a few segments behind the newest one.
 */
export const atLiveEdge = (
  segment: { readonly startMs: number; readonly durationMs: number },
  now: number,
): boolean =>
  segment.startMs + segment.durationMs >= now - Math.max(LIVE_EDGE_MILLIS, 6 * segment.durationMs);

/**
 * Who asks for a converted segment: the playback session (`holder`, which holds one picture
 * place), the picture conversion it counts for (`liveStream` or `sessionStream`), and the
 * channel whose live edge it plays at, if it does (its new segments are then converted ahead).
 */
export interface Requester {
  readonly holder: string;
  readonly stream: string;
  readonly liveEdgeOf: string | undefined;
}

/** A live conversion in use, for converting new segments ahead: who fetches it, and when last. */
interface LiveConversion {
  readonly name: string;
  readonly variant: Variant;
  readonly fetchers: ReadonlyMap<string, number>;
}

/** The picture conversion a session holds a place for, and when it last fetched from it. */
interface Place {
  readonly key: string;
  readonly seen: number;
}

const exists = (path: string) =>
  Effect.promise(() =>
    stat(path).then(
      (info) => info.isFile(),
      () => false,
    ),
  );

const makeTranscoder = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const runner = yield* FfmpegRunner;
  const scope = yield* Effect.scope;
  const root = join(config.cacheDir, "transcode");
  const cores = availableParallelism();

  // Nothing cached survives a restart: the variants or the segments may have changed.
  yield* Effect.promise(() => rm(root, { recursive: true, force: true }));
  yield* Effect.promise(() => mkdir(root, { recursive: true }));

  const audioJobs = yield* Semaphore.make(Math.max(2, cores));
  // Sized for the default setting until the first picture conversion is decided (`videoBusy`).
  const hardwareJobs = yield* Semaphore.make(
    pictureJobSlots(defaultPictureConversionLimit, "qsv", cores),
  );
  const softwareJobs = yield* Semaphore.make(
    pictureJobSlots(defaultPictureConversionLimit, "software", cores),
  );
  const jobs = new Map<string, Job>();
  /** The source segment of each converted file, so the sweep sees when it was purged. */
  const sources = new Map<string, string>();
  /** The picture place each playback session holds (`conversionKey`), by session. */
  const places = yield* Ref.make(new Map<string, Place>());
  /** Live conversions in use per channel, by variant name. */
  const live = yield* Ref.make(new Map<string, ReadonlyMap<string, LiveConversion>>());

  /**
   * Records who fetches which live conversion: `holder` now fetches `name` at `channelId`'s live
   * edge (or, with `undefined`, nothing at any live edge any more), so whatever it fetched before
   * stops converting ahead unless someone else still fetches it.
   */
  const fetchLive = (
    holder: string,
    at: { channelId: string; name: string; variant: Variant } | undefined,
    now: number,
  ) =>
    Ref.update(live, (map) => {
      const next = new Map<string, ReadonlyMap<string, LiveConversion>>();
      for (const [channelId, variants] of map) {
        const kept = new Map<string, LiveConversion>();
        for (const [name, conversion] of variants) {
          const fetchers = new Map(conversion.fetchers);
          fetchers.delete(holder);
          for (const [other, seen] of fetchers) {
            if (now - seen >= LIVE_AHEAD_IDLE_MILLIS) fetchers.delete(other);
          }
          if (fetchers.size > 0) kept.set(name, { ...conversion, fetchers });
        }
        if (kept.size > 0) next.set(channelId, kept);
      }
      if (at !== undefined) {
        const variants = new Map(next.get(at.channelId));
        const fetchers = new Map(variants.get(at.name)?.fetchers);
        fetchers.set(holder, now);
        variants.set(at.name, { name: at.name, variant: at.variant, fetchers });
        next.set(at.channelId, variants);
      }
      return next;
    });

  const permits = (variant: Variant) =>
    variant.video._tag !== "Encode"
      ? audioJobs
      : variant.video.encoder === "software"
        ? softwareJobs
        : hardwareJobs;

  /** Probes and converts one segment into `output`; `undefined` when ffmpeg failed. */
  const convert = (request: SegmentRequest, output: string) =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      const audioTrack =
        request.variant.audio._tag === "Encode" ? request.variant.audio.trackIndex : 0;
      const probed = yield* runner.run(probeArgs(request.file), {
        binary: "ffprobe",
        timeout: Duration.seconds(20),
      });
      const partial = `${output}.${randomUUID()}.part`;
      yield* Effect.promise(() => mkdir(dirname(output), { recursive: true }));
      yield* (
        runner
          .run(
            segmentArgs({
              segment: request.file,
              lookback: request.lookback,
              variant: request.variant,
              probe: parseSegmentProbe(probed.stdout, audioTrack),
              output: partial,
            }),
            { timeout: JOB_TIMEOUT },
          )
          // Failed or interrupted: no half-written file stays behind.
          .pipe(Effect.onError(() => Effect.promise(() => rm(partial, { force: true }))))
      );
      // Known before it appears, so the sweep never takes it for one whose source is gone.
      sources.set(output, request.file);
      const renamed = yield* Effect.promise(() =>
        rename(partial, output).then(
          () => true,
          () => false,
        ),
      );
      if (!renamed && !(yield* exists(output))) sources.delete(output);
      const took = (yield* Clock.currentTimeMillis) - started;
      yield* Effect.logDebug("Converted a segment").pipe(
        Effect.annotateLogs({ variant: request.name, sequence: request.sequence, millis: took }),
      );
      return (yield* exists(output)) ? output : undefined;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not convert a segment", cause).pipe(
          Effect.annotateLogs({
            variant: request.name,
            captureId: request.captureId,
            sequence: request.sequence,
          }),
          Effect.as(undefined),
        ),
      ),
    );

  /**
   * Waits for a job as one of its waiters; the last waiter to leave stops it. A job being
   * stopped is forgotten at once, so a request in the meantime converts afresh instead of
   * waiting for one that is going away.
   */
  const waitFor = (job: Job) =>
    Effect.suspend(() => {
      job.waiters += 1;
      return Deferred.await(job.done);
    }).pipe(
      Effect.onExit(() =>
        Effect.suspend(() => {
          job.waiters -= 1;
          const fiber = job.fiber;
          if (job.waiters > 0 || job.pinned || fiber === undefined) return Effect.void;
          if (jobs.get(job.output) === job) jobs.delete(job.output);
          return Effect.asVoid(Effect.forkIn(Fiber.interrupt(fiber), scope));
        }),
      ),
    );

  /**
   * Starts converting into `output`. A look-ahead (`pinned`) takes a job slot only when one is
   * free right now: segments someone waits for queue for slots, a look-ahead never does. One
   * that finds none gives up, unless a request joined it meanwhile: then it queues for that
   * request and stops when it leaves.
   */
  const start = (request: SegmentRequest, output: string, pinned: boolean) =>
    Effect.gen(function* () {
      // Made and registered in one step, so a second request cannot slip in between.
      const job: Job = {
        output,
        done: Deferred.makeUnsafe(),
        fiber: undefined,
        waiters: 0,
        pinned,
        skipped: false,
      };
      jobs.set(output, job);
      const slots = permits(request.variant);
      const queued = convert(request, output).pipe(slots.withPermits(1));
      const run = !pinned
        ? queued
        : Effect.uninterruptibleMask((restore) =>
            Effect.flatMap(slots.takeIfAvailable(1), (free) =>
              free
                ? restore(convert(request, output)).pipe(Effect.ensuring(slots.release(1)))
                : job.waiters > 0
                  ? // Someone wants it after all: it queues like theirs, and stops with them.
                    Effect.suspend(() => {
                      job.pinned = false;
                      return restore(queued);
                    })
                  : Effect.sync(() => {
                      job.skipped = true;
                      return undefined;
                    }),
            ),
          );
      job.fiber = yield* run.pipe(
        Effect.onExit((exit) =>
          Effect.suspend(() => {
            if (jobs.get(output) === job) jobs.delete(output);
            return Deferred.done(job.done, Exit.isSuccess(exit) ? exit : Exit.succeed(undefined));
          }),
        ),
        Effect.forkIn(scope),
      );
      return job;
    });

  const outputOf = (request: SegmentRequest) =>
    join(root, request.name, request.captureId, `${request.sequence}.ts`);

  /** The converted file, converting it once however many ask at the same time. */
  const ensure = (request: SegmentRequest): Effect.Effect<string | undefined> =>
    Effect.gen(function* () {
      const output = outputOf(request);
      if (yield* exists(output)) return output;
      const job = jobs.get(output) ?? (yield* start(request, output, false));
      const file = yield* waitFor(job);
      // Joined a look-ahead that found no free slot: queue for one now.
      return job.skipped ? yield* ensure(request) : file;
    });

  /** Starts converting a segment ahead unless it is cached or converting already. */
  const ahead = (request: SegmentRequest) =>
    Effect.gen(function* () {
      const output = outputOf(request);
      if (yield* exists(output)) return;
      // Already converting for someone: it goes on as long as they wait.
      if (jobs.has(output)) return;
      yield* start(request, output, true);
    });

  /** Deletes old converted segments, those whose source is gone, and the oldest over the cap. */
  const sweep = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const files: Array<{ path: string; mtimeMs: number; size: number }> = [];
    yield* Effect.promise(async () => {
      const walk = async (directory: string): Promise<void> => {
        const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
          const path = join(directory, entry.name);
          if (entry.isDirectory()) {
            await walk(path);
            // A job may just have made it and not opened its file yet.
            const busy = [...jobs.keys()].some((output) => output.startsWith(`${path}/`));
            const made = await stat(path).then(
              (info) => info.mtimeMs,
              () => 0,
            );
            if (!busy && now - made > DIRECTORY_GRACE_MILLIS) {
              await rmdir(path).catch(() => undefined);
            }
            continue;
          }
          if (!entry.name.endsWith(".ts")) continue;
          const info = await stat(path).catch(() => undefined);
          if (info === undefined) continue;
          const source = sources.get(path);
          const purged =
            source === undefined ||
            (await stat(inputFile(source)).then(
              () => false,
              () => true,
            ));
          if (now - info.mtimeMs > CACHE_TTL_MILLIS || purged) {
            await unlink(path).catch(() => undefined);
            sources.delete(path);
          } else {
            files.push({ path, mtimeMs: info.mtimeMs, size: info.size });
          }
        }
      };
      await walk(root);
      let total = files.reduce((sum, file) => sum + file.size, 0);
      for (const file of files.toSorted((a, b) => a.mtimeMs - b.mtimeMs)) {
        if (total <= CACHE_MAX_BYTES) break;
        await unlink(file.path).catch(() => undefined);
        sources.delete(file.path);
        total -= file.size;
      }
    });
  });
  yield* sweep.pipe(Effect.repeat(Schedule.spaced(SWEEP_EVERY)), Effect.forkScoped);

  /**
   * The places still in use at `now`: a place nobody fetched from for {@link VIDEO_IDLE_MILLIS}
   * is let go here, so sessions that vanished without ending leave nothing behind.
   */
  const activeIn = (map: ReadonlyMap<string, Place>, now: number) =>
    new Map([...map].filter(([, place]) => now - place.seen < VIDEO_IDLE_MILLIS));
  const activePlaces = (now: number) =>
    Ref.modify(places, (map) => {
      const active = activeIn(map, now);
      return [active, active.size === map.size ? map : active] as const;
    });

  /**
   * `holder`'s place is the picture conversion `key` from now on (it moves, never doubles), in
   * one step with dropping idle places, so a concurrent hold or release is never lost.
   */
  const hold = (holder: string, key: string) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Ref.update(places, (map) => activeIn(map, now).set(holder, { key, seen: now })),
    );

  return {
    /**
     * The converted segment's file, converting it first unless it is cached or already
     * converting; `undefined` when conversion failed (the route answers 503 and the player
     * retries). The `requester`'s place moves to this rung's picture conversion, and at the live
     * edge this rung (and only this one) keeps converting ahead for it.
     */
    segment: (request: SegmentRequest, requester: Requester | undefined) =>
      Effect.gen(function* () {
        if (requester !== undefined) {
          if (convertsVideo(request.variant)) {
            yield* hold(requester.holder, conversionKey(requester.stream, request.name));
          }
          const now = yield* Clock.currentTimeMillis;
          const channelId = requester.liveEdgeOf;
          yield* fetchLive(
            requester.holder,
            channelId === undefined
              ? undefined
              : { channelId, name: request.name, variant: request.variant },
            now,
          );
        }
        return yield* ensure(request);
      }),
    /**
     * `holder` fetched a segment that is not converted (the original rung, or a converted rung's
     * segment served as stored while every picture conversion is in use): whatever live rung it
     * fetched before stops converting ahead at once, unless someone else still fetches it.
     */
    fetchedStored: (holder: string) =>
      Effect.gen(function* () {
        // Called for every such segment: nothing to do for a session at no live rung.
        const fetching = [...(yield* Ref.get(live)).values()].some((variants) =>
          [...variants.values()].some((conversion) => conversion.fetchers.has(holder)),
        );
        if (fetching) yield* fetchLive(holder, undefined, yield* Clock.currentTimeMillis);
      }),
    /** The sessions holding a picture place, expired or not (for tests and diagnostics). */
    holders: Effect.map(Ref.get(places), (map) => [...map.keys()]),
    /** The live conversions of a channel someone at its edge fetched recently, to convert ahead. */
    liveInUse: (channelId: string) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const variants = (yield* Ref.get(live)).get(channelId);
        return [...(variants?.values() ?? [])].filter((conversion) =>
          [...conversion.fetchers.values()].some((seen) => now - seen < LIVE_AHEAD_IDLE_MILLIS),
        );
      }),
    /**
     * Starts converting a segment ahead in the background (the one after a picture segment, a
     * new live segment), on a free job slot only.
     */
    warm: ahead,
    /** Sweeps the cache now (it also runs every minute). */
    sweep,
    /** Holds a place for `holder`'s picture conversion `key` (a session starting on it). */
    hold,
    /**
     * Lets go of everything a session holds (it ended): its picture place at once, instead of
     * after `VIDEO_IDLE_MILLIS` without requests, so someone switching channels gets a slot
     * straight away; and its live rung's converting ahead.
     */
    release: (holder: string) =>
      Effect.gen(function* () {
        yield* Ref.update(places, (map) => {
          if (!map.has(holder)) return map;
          const next = new Map(map);
          next.delete(holder);
          return next;
        });
        yield* fetchLive(holder, undefined, yield* Clock.currentTimeMillis);
      }),
    /**
     * Whether `holder` may not start the picture conversion `key` on `encoder`: as many other
     * conversions as the setting (`limit`, read live by the caller) allows are in use. Never with
     * no limit; never for a session that already holds a place (it moves there), nor for a
     * conversion already in use (its viewers share it). It also sizes the encoder's picture job
     * slots to the setting (`pictureJobSlots`), so a change applies without a restart.
     */
    videoBusy: (holder: string, key: string, encoder: Encoder, limit: PictureConversionLimit) =>
      Effect.gen(function* () {
        yield* (encoder === "software" ? softwareJobs : hardwareJobs).resize(
          pictureJobSlots(limit, encoder, cores),
        );
        const allowed = pictureConversionCount(limit, encoder, cores);
        if (allowed === undefined) return false;
        const active = [...(yield* activePlaces(yield* Clock.currentTimeMillis))];
        if (active.some(([other]) => other === holder)) return false;
        const keys = new Set(active.map(([, place]) => place.key));
        return !keys.has(key) && keys.size >= allowed;
      }),
  };
});

/** Converts segments for sessions that cannot play the original. */
export class Transcoder extends Context.Service<
  Transcoder,
  Effect.Success<typeof makeTranscoder>
>()("@slipstream/server/Transcoder") {
  static readonly layer = Layer.effect(Transcoder, makeTranscoder);
}
