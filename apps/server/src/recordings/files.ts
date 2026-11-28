/**
 * Every finished recording gets its own file in the recordings directory: its segments one after
 * the other in one MPEG-TS file, named like its place in the library ("Collections & shows"),
 * so a Plex or Jellyfin library can point there. Nothing is converted; MPEG-TS segments of one
 * stream join byte by byte.
 *
 * The file is written next to its final name and renamed when complete, then indexed
 * (`recording_files`, and each segment's byte range in `recording_file_segments`). From then on
 * retention lets the segments go from the cache (`segmentFates`) and they play from the file
 * (`hls/service.ts`). A file whose recording is gone is deleted here too, with folders left
 * empty, so the recordings directory only ever holds what the library shows.
 *
 * A file that joins several capture runs (a reconnect, a server restart) would jump back in time
 * at each one, since every run starts its media time near zero. Each run after the first is
 * moved to continue the one before it (`timestamps.ts`), by an amount stored per run
 * (`run_shifts`) so that a segment has the same bytes in every file that holds it. Files written
 * before that are moved once, in place.
 */
import { mkdir, open, readdir, readFile, rename, rm, rmdir, stat } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { and, asc, eq, inArray, notInArray } from "drizzle-orm";
import { Clock, Duration, Effect, Layer, Schedule } from "effect";
import { exportPath, isAnchor, isHidden } from "@slipstream/domain";
import { pathLabels } from "@slipstream/i18n";
import { overlapping } from "../captures/segments.ts";
import { ServerConfig } from "../config.ts";
import { Db } from "../db/client.ts";
import {
  captures,
  recordingFileSegments,
  recordingFiles,
  recordings,
  runShifts,
  segments,
} from "../db/schema.ts";
import { inside, type SegmentBytes } from "../hls/segment-input.ts";
import { Recordings } from "./service.ts";
import { loadRecordings, retainedRange } from "./store.ts";
import { firstTimestamp, shiftTimestamps, TICKS_PER_MS, wrap } from "./timestamps.ts";

/** How often the writer looks for finished recordings without a file, and for orphans. */
const FILE_INTERVAL = Duration.minutes(1);
/** The extension of a recording's file: MPEG-TS, as the segments are. */
const EXTENSION = "ts";

/** One segment as it goes into a recording's file. */
interface Part {
  readonly captureId: string;
  readonly sequence: number;
  readonly runId: string;
  readonly startMs: number;
  readonly bytes: SegmentBytes;
  /** Its bytes are a slice of a file whose runs are moved already (`retimed`). */
  readonly moved: boolean;
}

/** How far each run's timestamps move, in 90 kHz ticks. */
type Shifts = ReadonlyMap<string, number>;

/** Where a part ended up in the file. */
interface Placed {
  readonly captureId: string;
  readonly sequence: number;
  readonly offset: number;
  readonly bytes: number;
}

/** Reads one part's bytes: its file in the cache, or its slice of another recording's file. */
const readPart = async (part: Part): Promise<Buffer> => {
  const { file, slice } = part.bytes;
  if (slice === undefined) return readFile(file);
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(slice.bytes);
    const { bytesRead } = await handle.read(buffer, 0, slice.bytes, slice.offset);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
};

/** The file a recording's file is written as until it is indexed. */
const partialOf = (target: string) => `${target}.part`;
/** The file an older recording file is rewritten as, with its runs moved, until it is marked. */
const retimingOf = (target: string) => `${target}.retime`;

/**
 * How far each run in `parts` moves: as stored (`known`), else so that it continues the part
 * before it in this file, else (the file's first run) not at all. Reads only the parts on each
 * side of a run change.
 */
const planShifts = async (parts: ReadonlyArray<Part>, known: Shifts): Promise<Shifts> => {
  const shifts = new Map(known);
  for (const [index, part] of parts.entries()) {
    const before = parts[index - 1];
    if (shifts.has(part.runId) || before?.runId === part.runId) continue;
    if (before === undefined) {
      shifts.set(part.runId, 0);
      continue;
    }
    const previous = firstTimestamp(await readPart(before));
    const own = firstTimestamp(await readPart(part));
    if (previous === undefined || own === undefined) {
      shifts.set(part.runId, 0);
      continue;
    }
    // Where the part before starts in the file, and so where this one should.
    const placedBefore = before.moved ? previous : wrap(previous + (shifts.get(before.runId) ?? 0));
    const expected = placedBefore + (part.startMs - before.startMs) * TICKS_PER_MS;
    shifts.set(part.runId, wrap(expected - own));
  }
  return shifts;
};

/** Whether writing `parts` with `shifts` changes any of their bytes. */
const movesAny = (parts: ReadonlyArray<Part>, shifts: Shifts): boolean =>
  parts.some((part) => !part.moved && (shifts.get(part.runId) ?? 0) !== 0);

/**
 * Writes `parts` one after the other into `into`, each moved by its run's shift, with their
 * offsets. The caller indexes them, then renames the file to its name.
 */
const writeParts = async (
  into: string,
  parts: ReadonlyArray<Part>,
  shifts: Shifts,
): Promise<Placed[]> => {
  await mkdir(dirname(into), { recursive: true });
  const handle = await open(into, "w");
  const placed: Array<Placed> = [];
  try {
    let offset = 0;
    for (const part of parts) {
      const data = await readPart(part);
      if (!part.moved) shiftTimestamps(data, shifts.get(part.runId) ?? 0);
      await handle.write(data);
      placed.push({
        captureId: part.captureId,
        sequence: part.sequence,
        offset,
        bytes: data.length,
      });
      offset += data.length;
    }
    await handle.sync();
  } catch (error) {
    await handle.close();
    await rm(into, { force: true });
    throw error;
  }
  await handle.close();
  return placed;
};

/** Every `.part` and `.retime` file under `root`. */
const partialFiles = async (root: string): Promise<Array<string>> => {
  const found: Array<string> = [];
  const walk = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith(".part") || entry.name.endsWith(".retime")) found.push(path);
    }
  };
  await walk(root);
  return found;
};

/** `path` with " (2)", " (3)"… before its extension until no file and no row has it. */
const freePath = async (root: string, path: string, taken: ReadonlySet<string>) => {
  const dot = path.lastIndexOf(".");
  const stem = path.slice(0, dot);
  const extension = path.slice(dot);
  for (let n = 1; ; n += 1) {
    const candidate = n === 1 ? path : `${stem} (${n})${extension}`;
    const exists = await stat(join(root, candidate)).then(
      () => true,
      () => false,
    );
    if (!exists && !taken.has(candidate)) return candidate;
  }
};

/** Deletes `file`, then each folder above it that is left empty, up to `root`. */
const removeWithFolders = async (root: string, file: string) => {
  await rm(file, { force: true });
  let folder = dirname(file);
  while (folder !== root && folder.startsWith(`${root}${sep}`)) {
    const removed = await rmdir(folder).then(
      () => true,
      () => false,
    );
    if (!removed) return;
    folder = dirname(folder);
  }
};

const makeWriter = Effect.gen(function* () {
  const { read, write } = yield* Db;
  const config = yield* ServerConfig;
  const library = yield* Recordings;
  const root = config.recordingsDir;

  /** The segments of a recording's retained range, and where each one's bytes are now. */
  const partsOf = (channelId: string, fromMs: number, toMs: number) =>
    read
      .select({
        captureId: segments.captureId,
        sequence: segments.sequence,
        runId: segments.runId,
        startMs: segments.startMs,
        path: segments.path,
        evicted: segments.evicted,
        directory: captures.directory,
        filedPath: recordingFiles.path,
        retimed: recordingFiles.retimed,
        offset: recordingFileSegments.offset,
        bytes: recordingFileSegments.bytes,
      })
      .from(segments)
      .innerJoin(captures, eq(captures.id, segments.captureId))
      .leftJoin(
        recordingFileSegments,
        and(
          eq(segments.evicted, true),
          eq(recordingFileSegments.captureId, segments.captureId),
          eq(recordingFileSegments.sequence, segments.sequence),
        ),
      )
      .leftJoin(recordingFiles, eq(recordingFiles.recordingId, recordingFileSegments.recordingId))
      .where(overlapping(channelId, fromMs, toMs))
      .groupBy(segments.captureId, segments.sequence)
      .orderBy(asc(segments.startMs), asc(segments.sequence))
      .pipe(
        Effect.map((rows) =>
          rows.flatMap((row): Array<Part> => {
            const of = {
              captureId: row.captureId,
              sequence: row.sequence,
              runId: row.runId,
              startMs: row.startMs,
            };
            if (!row.evicted) {
              const file = inside(row.directory, row.path);
              return file === undefined ? [] : [{ ...of, bytes: { file }, moved: false }];
            }
            const file = row.filedPath === null ? undefined : inside(root, row.filedPath);
            if (file === undefined || row.offset === null || row.bytes === null) return [];
            return [
              {
                ...of,
                bytes: { file, slice: { offset: row.offset, bytes: row.bytes } },
                moved: row.retimed === true,
              },
            ];
          }),
        ),
        Effect.orDie,
      );

  /** The stored shift of each of `runIds`. */
  const knownShifts = (runIds: ReadonlyArray<string>) =>
    read
      .select()
      .from(runShifts)
      .where(inArray(runShifts.runId, [...new Set(runIds)]))
      .pipe(
        Effect.map((rows) => new Map(rows.map((row) => [row.runId, row.ticks]))),
        Effect.orDie,
      );

  /** Plans the shifts of `parts`' runs; `fresh` are the ones not stored yet. */
  const shiftsFor = (parts: ReadonlyArray<Part>) =>
    Effect.gen(function* () {
      const known = yield* knownShifts(parts.map((part) => part.runId));
      const shifts = yield* Effect.tryPromise(() => planShifts(parts, known));
      const fresh = [...shifts].filter(([runId]) => !known.has(runId));
      return { shifts, fresh };
    });

  /** Stores newly planned run shifts (inside the transaction that indexes their file). */
  const storeShifts = (
    tx: Parameters<Parameters<typeof write.transaction>[0]>[0],
    fresh: ReadonlyArray<readonly [string, number]>,
  ) =>
    Effect.forEach(
      fresh,
      ([runId, ticks]) => tx.insert(runShifts).values({ runId, ticks }).onConflictDoNothing(),
      { discard: true },
    );

  /** Writes and indexes the file of one finished recording. */
  const fileOne = (stored: Effect.Success<ReturnType<typeof loadRecordings>>[number]) =>
    Effect.gen(function* () {
      const { recording } = stored;
      const range = retainedRange(stored);
      const parts = yield* partsOf(recording.channelId, range.startMs, range.endMs);
      // Nothing captured: there is nothing to keep.
      if (parts.length === 0) return;
      const group = yield* library.libraryPath(recording.id);
      if (group === undefined) return;
      const taken = new Set(
        (yield* read
          .select({ path: recordingFiles.path })
          .from(recordingFiles)
          .pipe(Effect.orDie)).map((row) => row.path),
      );
      const path = yield* Effect.promise(() =>
        freePath(root, exportPath(group, pathLabels(), EXTENSION), taken),
      );
      const target = join(root, path);
      const { shifts, fresh } = yield* shiftsFor(parts);
      const placed = yield* Effect.tryPromise(() => writeParts(partialOf(target), parts, shifts));
      const now = yield* Clock.currentTimeMillis;
      const total = placed.reduce((sum, part) => sum + part.bytes, 0);
      const indexed = yield* write
        .transaction((tx) =>
          Effect.gen(function* () {
            // It may have been deleted while its file was written.
            const [still] = yield* tx
              .select({ id: recordings.id })
              .from(recordings)
              .where(eq(recordings.id, recording.id));
            if (still === undefined) return false;
            yield* storeShifts(tx, fresh);
            yield* tx.insert(recordingFiles).values({
              recordingId: recording.id,
              path,
              bytes: total,
              createdAt: now,
              retimed: true,
            });
            for (const part of placed) {
              yield* tx
                .insert(recordingFileSegments)
                .values({ recordingId: recording.id, ...part });
            }
            return true;
          }),
        )
        .pipe(Effect.orDie);
      if (!indexed) {
        yield* Effect.promise(() => removeWithFolders(root, partialOf(target)));
        return;
      }
      // Indexed first: a stop in between leaves a partial file `repair` finishes, never a
      // complete file nothing knows about.
      yield* Effect.tryPromise(() => rename(partialOf(target), target));
      yield* Effect.logInfo("Wrote a recording's file").pipe(
        Effect.annotateLogs({ recording: recording.id, path, bytes: total }),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not write a recording's file; trying again later", cause).pipe(
          Effect.annotateLogs({ recording: stored.recording.id }),
        ),
      ),
    );

  /** Files of recordings that no longer exist go, with their index. */
  const removeOrphans = Effect.gen(function* () {
    const orphans = yield* read
      .select({ recordingId: recordingFiles.recordingId, path: recordingFiles.path })
      .from(recordingFiles)
      .where(
        notInArray(recordingFiles.recordingId, read.select({ id: recordings.id }).from(recordings)),
      )
      .pipe(Effect.orDie);
    for (const orphan of orphans) {
      const file = inside(root, orphan.path);
      if (file !== undefined) yield* Effect.promise(() => removeWithFolders(root, file));
      yield* write
        .transaction((tx) =>
          Effect.gen(function* () {
            yield* tx
              .delete(recordingFileSegments)
              .where(eq(recordingFileSegments.recordingId, orphan.recordingId));
            yield* tx
              .delete(recordingFiles)
              .where(eq(recordingFiles.recordingId, orphan.recordingId));
          }),
        )
        .pipe(Effect.orDie);
      yield* Effect.logInfo("Deleted the file of a deleted recording").pipe(
        Effect.annotateLogs({ recording: orphan.recordingId, path: orphan.path }),
      );
    }
  });

  /**
   * Moves the runs of a file written before files were retimed, once: rewritten next to it with
   * its runs moved, marked, then renamed over it. Byte ranges stay where they were.
   */
  const retimeOne = (file: { readonly recordingId: string; readonly path: string }) =>
    Effect.gen(function* () {
      const target = inside(root, file.path);
      if (target === undefined) return;
      const rows = yield* read
        .select({
          captureId: recordingFileSegments.captureId,
          sequence: recordingFileSegments.sequence,
          offset: recordingFileSegments.offset,
          bytes: recordingFileSegments.bytes,
          runId: segments.runId,
          startMs: segments.startMs,
        })
        .from(recordingFileSegments)
        .innerJoin(
          segments,
          and(
            eq(segments.captureId, recordingFileSegments.captureId),
            eq(segments.sequence, recordingFileSegments.sequence),
          ),
        )
        .where(eq(recordingFileSegments.recordingId, file.recordingId))
        .orderBy(asc(recordingFileSegments.offset))
        .pipe(Effect.orDie);
      const parts = rows.map((row): Part => ({
        captureId: row.captureId,
        sequence: row.sequence,
        runId: row.runId,
        startMs: row.startMs,
        bytes: { file: target, slice: { offset: row.offset, bytes: row.bytes } },
        moved: false,
      }));
      const { shifts, fresh } = yield* shiftsFor(parts);
      const rewrite = movesAny(parts, shifts);
      if (rewrite) yield* Effect.tryPromise(() => writeParts(retimingOf(target), parts, shifts));
      yield* write
        .transaction((tx) =>
          Effect.gen(function* () {
            yield* storeShifts(tx, fresh);
            yield* tx
              .update(recordingFiles)
              .set({ retimed: true })
              .where(eq(recordingFiles.recordingId, file.recordingId));
          }),
        )
        .pipe(Effect.orDie);
      // Marked first: a stop in between leaves a complete rewrite `repair` renames.
      if (rewrite) {
        yield* Effect.tryPromise(() => rename(retimingOf(target), target));
        yield* Effect.logInfo("Moved the timestamps of a recording's file").pipe(
          Effect.annotateLogs({ recording: file.recordingId, path: file.path }),
        );
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "Could not move a recording file's timestamps; trying again later",
          cause,
        ).pipe(Effect.annotateLogs({ recording: file.recordingId })),
      ),
    );

  /** Files from before files were retimed get their runs moved. */
  const retimeOlder = Effect.gen(function* () {
    const older = yield* read
      .select({ recordingId: recordingFiles.recordingId, path: recordingFiles.path })
      .from(recordingFiles)
      .where(eq(recordingFiles.retimed, false))
      .orderBy(asc(recordingFiles.createdAt))
      .pipe(Effect.orDie);
    for (const file of older) yield* retimeOne(file);
  });

  /**
   * After a stop in the middle of writing: an indexed file still under its partial name gets its
   * name, a rewrite that was marked done replaces its file, and partial files nothing indexed or
   * marked (a write that never finished) are deleted.
   */
  const repair = Effect.gen(function* () {
    const rows = yield* read
      .select({ path: recordingFiles.path, retimed: recordingFiles.retimed })
      .from(recordingFiles)
      .pipe(Effect.orDie);
    const finished = new Set(
      rows.flatMap((row) => {
        const file = inside(root, row.path);
        return file === undefined ? [] : [partialOf(file)];
      }),
    );
    for (const row of rows) {
      const file = inside(root, row.path);
      if (file !== undefined && row.retimed) finished.add(retimingOf(file));
    }
    yield* Effect.promise(async () => {
      for (const partial of await partialFiles(root)) {
        if (finished.has(partial))
          await rename(partial, partial.slice(0, partial.lastIndexOf(".")));
        else await removeWithFolders(root, partial);
      }
    });
  });

  /** One pass: file every finished recording that has none yet, then remove orphans. */
  const run = Effect.gen(function* () {
    const finished = yield* loadRecordings(
      read,
      inArray(recordings.state, ["completed", "incomplete"]),
    );
    for (const stored of finished) {
      // Deleted ones go soon; they keep playing from the cache until then.
      if (stored.filed || isAnchor(stored.recording) || isHidden(stored.recording)) continue;
      yield* fileOne(stored);
    }
    yield* retimeOlder;
    yield* removeOrphans;
  });

  return { run, repair };
});

/** What the writer does at start, now (tests): repair, then one pass. */
export const writeRecordingFiles = Effect.flatMap(makeWriter, (writer) =>
  Effect.andThen(writer.repair, writer.run),
);

/**
 * Writes the files of finished recordings, and deletes those of deleted ones, in the background
 * for the server's lifetime: once at start (after finishing what a stop interrupted; recordings
 * from before files existed get theirs), then every minute.
 */
export const RecordingFileWriter = Layer.effectDiscard(
  Effect.gen(function* () {
    const writer = yield* makeWriter;
    const pass = writer.run.pipe(
      Effect.catchCause((cause) => Effect.logError("Writing recording files failed", cause)),
    );
    yield* writer.repair.pipe(
      Effect.catchCause((cause) => Effect.logError("Repairing recording files failed", cause)),
      Effect.andThen(pass.pipe(Effect.repeat(Schedule.spaced(FILE_INTERVAL)))),
      Effect.forkScoped,
    );
  }),
);
