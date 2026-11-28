/**
 * A recording's file that joins two capture runs (each starting its media time near zero) plays
 * on without jumping back: the second run's timestamps are moved to continue the first, and a
 * file written before that gets the same move once, in place.
 */
import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeStreamInfo } from "../src/db/codec.ts";
import { captures, recordingFiles, recordings, runShifts, segments } from "../src/db/schema.ts";
import { firstTimestamp } from "../src/recordings/timestamps.ts";
import { Browser, startTestServer, type TestServer } from "./harness.ts";
import { testSettings } from "./support.ts";

const run = promisify(execFile);
const ffmpeg = testSettings("").ffmpegPath;
const ffprobe = ffmpeg.replace(/ffmpeg$/u, "ffprobe");
const hasFfmpeg =
  spawnSync(ffmpeg, ["-version"]).status === 0 && spawnSync(ffprobe, ["-version"]).status === 0;

/** Seconds of one test segment. */
const SECONDS = 4;

let server: TestServer;
let admin: Browser;
let channelId: string;
let seededFrom: number;
/** The two segments as captured: each its own run, media time starting near zero. */
const captured: Array<Buffer> = [];

const playableInfo = storeStreamInfo({
  container: "mpegts",
  audio: [{ codec: "aac", channels: 2 }],
  probedAt: DateTime.makeUnsafe(0),
});

/** Every packet's presentation time in `file`, in seconds, in file order. */
const packetTimes = async (file: string) => {
  const { stdout } = await run(ffprobe, [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "packet=pts_time",
    "-of",
    "csv=p=0",
    file,
  ]);
  return stdout
    .split("\n")
    .map((line) => Number.parseFloat(line))
    .filter((time) => Number.isFinite(time) && time > 0);
};

beforeAll(async () => {
  if (!hasFfmpeg) return;
  server = await startTestServer();
  admin = new Browser(server.url);
  await admin.request("POST", "/api/auth/setup", {
    username: "admin",
    displayName: "Admin",
    password: "correct horse battery staple",
  });
  const channel = await admin.request("POST", "/api/channels", {
    name: "Sport",
    favourite: false,
    hidden: false,
  });
  channelId = (channel.json as { id: string }).id;
  const directory = join(server.root, "cache", "captures", "capture-runs");
  mkdirSync(directory, { recursive: true });
  seededFrom = Date.now() - 2 * 3_600_000;
  for (const sequence of [0, 1]) {
    const file = join(directory, `r000${sequence + 1}-000000.ts`);
    await run(ffmpeg, [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `testsrc2=s=160x120:r=25:d=${SECONDS}`,
      "-c:v",
      "libx264",
      "-g",
      "25",
      "-pix_fmt",
      "yuv420p",
      "-f",
      "mpegts",
      "-y",
      file,
    ]);
    captured.push(readFileSync(file));
  }
  await server.run(
    Effect.gen(function* () {
      yield* server.db.write.insert(captures).values({
        id: "capture-runs",
        channelId,
        sourceStreamId: "stream-1",
        streamInfo: playableInfo,
        startedAt: seededFrom,
        endedAt: seededFrom + 2 * SECONDS * 1000,
        state: "stopped",
        stats: { bytes: 0, segments: 2, reconnects: 1 },
        directory,
      });
      yield* server.db.write.insert(segments).values(
        [0, 1].map((sequence) => ({
          captureId: "capture-runs",
          sequence,
          runId: `run-${sequence + 1}`,
          startMs: seededFrom + sequence * SECONDS * 1000,
          durationMs: SECONDS * 1000,
          bytes: captured[sequence]?.length ?? 0,
          path: `r000${sequence + 1}-000000.ts`,
        })),
      );
    }),
  );
});

afterAll(async () => {
  await server?.close();
});

describe.skipIf(!hasFfmpeg)("recording file timestamps", () => {
  let file: string;

  /** The file's two segments: where the second starts against the first, in 90 kHz ticks. */
  const handover = () => {
    const data = readFileSync(file);
    const first = firstTimestamp(data.subarray(0, captured[0]?.length));
    const second = firstTimestamp(data.subarray(captured[0]?.length));
    return (second ?? 0) - (first ?? 0);
  };

  it("moves a later run to continue the one before it", async () => {
    // Both runs start their media time at the same place, as two ffmpeg runs do.
    expect(firstTimestamp(captured[1] ?? Buffer.alloc(0))).toBe(
      firstTimestamp(captured[0] ?? Buffer.alloc(0)),
    );
    const created = await admin.request("POST", "/api/recordings", {
      _tag: "Manual",
      channelId,
      range: {
        start: new Date(Date.now() - 60_000).toISOString(),
        end: new Date(Date.now() + 3_600_000).toISOString(),
      },
      title: "Two runs",
    });
    expect(created.status).toBe(200);
    const recordingId = (created.json as { id: string }).id;
    await server.run(
      server.db.write
        .update(recordings)
        .set({ state: "completed", start: seededFrom, end: seededFrom + 2 * SECONDS * 1000 })
        .where(eq(recordings.id, recordingId)),
    );
    await server.writeRecordingFiles();
    const [row] = await server.run(server.db.read.select().from(recordingFiles));
    expect(row?.retimed).toBe(true);
    file = join(server.root, "recordings", row?.path ?? "");

    expect(handover()).toBe(SECONDS * 1000 * 90);
    const times = await packetTimes(file);
    const span = Math.max(...times) - Math.min(...times);
    expect(span).toBeGreaterThan(2 * SECONDS - 0.5);
    expect(span).toBeLessThan(2 * SECONDS + 0.5);
    // Same bytes count, so every segment kept its place.
    expect(readFileSync(file).length).toBe((captured[0]?.length ?? 0) + (captured[1]?.length ?? 0));
    const shifts = await server.run(server.db.read.select().from(runShifts));
    expect(shifts.find((shift) => shift.runId === "run-1")?.ticks).toBe(0);
    expect(shifts.find((shift) => shift.runId === "run-2")?.ticks).toBe(SECONDS * 1000 * 90);
  });

  it("moves a file written before that once, in place", async () => {
    // What 0.1.9 wrote: the runs as captured, not marked.
    writeFileSync(file, Buffer.concat(captured));
    await server.run(
      Effect.gen(function* () {
        yield* server.db.write.update(recordingFiles).set({ retimed: false });
        yield* server.db.write.delete(runShifts);
      }),
    );
    expect(handover()).toBe(0);
    await server.writeRecordingFiles();
    expect(handover()).toBe(SECONDS * 1000 * 90);
    const [row] = await server.run(server.db.read.select().from(recordingFiles));
    expect(row?.retimed).toBe(true);
    // Moved once: the next pass leaves it alone.
    await server.writeRecordingFiles();
    expect(handover()).toBe(SECONDS * 1000 * 90);
  });
});
