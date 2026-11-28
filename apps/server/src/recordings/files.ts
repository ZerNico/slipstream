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
  segments,
} from "../db/schema.ts";
import { inside, type SegmentBytes } from "../hls/segment-input.ts";
import { Recordings } from "./service.ts";
import { loadRecordings, retainedRange } from "./store.ts";

/** How often the writer looks for finished recordings without a file, and for orphans. */
const FILE_INTERVAL = Duration.minutes(1);
/** The extension of a recording's file: MPEG-TS, as the segments are. */
const EXTENSION = "ts";

/** One segment as it goes into a recording's file. */
interface Part {
  readonly captureId: string;
  readonly sequence: number;
  readonly bytes: SegmentBytes;
}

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

/**
 * Writes `parts` one after the other into `target`'s partial file, with their offsets. The
 * caller indexes them, then renames the partial file to `target`.
 */
const writeParts = async (target: string, parts: ReadonlyArray<Part>): Promise<Placed[]> => {
  await mkdir(dirname(target), { recursive: true });
  const partial = partialOf(target);
  const handle = await open(partial, "w");
  const placed: Array<Placed> = [];
  try {
    let offset = 0;
    for (const part of parts) {
      const data = await readPart(part);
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
    await rm(partial, { force: true });
    throw error;
  }
  await handle.close();
  return placed;
};

/** Every `.part` file under `root`. */
const partialFiles = async (root: string): Promise<Array<string>> => {
  const found: Array<string> = [];
  const walk = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith(".part")) found.push(path);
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
        path: segments.path,
        evicted: segments.evicted,
        directory: captures.directory,
        filedPath: recordingFiles.path,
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
            if (!row.evicted) {
              const file = inside(row.directory, row.path);
              return file === undefined
                ? []
                : [{ captureId: row.captureId, sequence: row.sequence, bytes: { file } }];
            }
            const file = row.filedPath === null ? undefined : inside(root, row.filedPath);
            if (file === undefined || row.offset === null || row.bytes === null) return [];
            return [
              {
                captureId: row.captureId,
                sequence: row.sequence,
                bytes: { file, slice: { offset: row.offset, bytes: row.bytes } },
              },
            ];
          }),
        ),
        Effect.orDie,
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
      const placed = yield* Effect.tryPromise(() => writeParts(target, parts));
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
            yield* tx
              .insert(recordingFiles)
              .values({ recordingId: recording.id, path, bytes: total, createdAt: now });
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
   * After a stop in the middle of writing: an indexed file still under its partial name gets its
   * name, and partial files nothing indexed (a write that never finished) are deleted.
   */
  const repair = Effect.gen(function* () {
    const rows = yield* read
      .select({ path: recordingFiles.path })
      .from(recordingFiles)
      .pipe(Effect.orDie);
    const indexed = new Set(
      rows.flatMap((row) => {
        const file = inside(root, row.path);
        return file === undefined ? [] : [file];
      }),
    );
    yield* Effect.promise(async () => {
      for (const partial of await partialFiles(root)) {
        const target = partial.slice(0, -".part".length);
        if (indexed.has(target)) await rename(partial, target);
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
