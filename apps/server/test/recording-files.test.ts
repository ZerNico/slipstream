/**
 * Finished recordings get their own file in the recordings directory: the segments joined in
 * order, named like the library path. Once the cache let a segment go, it plays from that file,
 * byte ranges included; the file goes when its recording does.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { and, eq, gte } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeStreamInfo } from "../src/db/codec.ts";
import {
  captures,
  recordingFileSegments,
  recordingFiles,
  recordings,
  segments,
} from "../src/db/schema.ts";
import { Browser, startTestServer, type TestServer } from "./harness.ts";
import { fetchMedia } from "./support.ts";

let server: TestServer;
let admin: Browser;
let channelId: string;
const segmentBytes = 1000;
const segmentCount = 4;
let seededFrom: number;
let directory: string;

const playableInfo = storeStreamInfo({
  container: "mpegts",
  audio: [{ codec: "aac", channels: 2 }],
  probedAt: DateTime.makeUnsafe(0),
});

/** The bytes of seeded segment `sequence`: filler with its own value, so order shows. */
const bytesOf = (sequence: number) => Buffer.alloc(segmentBytes, sequence + 1);

beforeAll(async () => {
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
  // A capture that wrote four six-second segments two hours ago.
  directory = join(server.root, "cache", "captures", "capture-1");
  mkdirSync(directory, { recursive: true });
  seededFrom = Date.now() - 2 * 3_600_000;
  const rows = Array.from({ length: segmentCount }, (_, sequence) => {
    const path = `r0001-${sequence}.ts`;
    writeFileSync(join(directory, path), bytesOf(sequence));
    return {
      captureId: "capture-1",
      sequence,
      runId: "run-1",
      startMs: seededFrom + sequence * 6000,
      durationMs: 6000,
      bytes: segmentBytes,
      path,
    };
  });
  await server.run(
    Effect.gen(function* () {
      yield* server.db.write.insert(captures).values({
        id: "capture-1",
        channelId,
        sourceStreamId: "stream-1",
        streamInfo: playableInfo,
        startedAt: seededFrom,
        endedAt: seededFrom + segmentCount * 6000,
        state: "stopped",
        stats: { bytes: segmentBytes * segmentCount, segments: segmentCount, reconnects: 0 },
        directory,
      });
      yield* server.db.write.insert(segments).values(rows);
    }),
  );
});

afterAll(async () => {
  await server?.close();
});

const fileRows = () =>
  server.run(
    Effect.gen(function* () {
      const files = yield* server.db.read.select().from(recordingFiles);
      const placed = yield* server.db.read
        .select()
        .from(recordingFileSegments)
        .orderBy(recordingFileSegments.sequence);
      return { files, placed };
    }),
  );

describe("recording files", () => {
  let recordingId: string;
  let file: string;

  it("joins a finished recording's segments into one file named like its library path", async () => {
    const created = await admin.request("POST", "/api/recordings", {
      _tag: "Manual",
      channelId,
      range: {
        start: new Date(Date.now() - 60_000).toISOString(),
        end: new Date(Date.now() + 3_600_000).toISOString(),
      },
      title: "Big race",
    });
    expect(created.status).toBe(200);
    recordingId = (created.json as { id: string }).id;
    // It ran two hours ago over the seeded segments: what the scheduler would have left.
    await server.run(
      server.db.write
        .update(recordings)
        .set({ state: "completed", start: seededFrom, end: seededFrom + segmentCount * 6000 })
        .where(eq(recordings.id, recordingId)),
    );

    await server.writeRecordingFiles();
    const { files, placed } = await fileRows();
    expect(files).toHaveLength(1);
    const [row] = files;
    expect(row?.recordingId).toBe(recordingId);
    expect(row?.path).toMatch(/^Big race\/.+\.ts$/u);
    expect(row?.bytes).toBe(segmentBytes * segmentCount);
    file = join(server.root, "recordings", row?.path ?? "");
    expect(readFileSync(file)).toEqual(
      Buffer.concat(Array.from({ length: segmentCount }, (_, sequence) => bytesOf(sequence))),
    );
    expect(placed.map((part) => [part.sequence, part.offset, part.bytes])).toEqual(
      Array.from({ length: segmentCount }, (_, sequence) => [
        sequence,
        sequence * segmentBytes,
        segmentBytes,
      ]),
    );

    // Written once: the next pass leaves it alone.
    await server.writeRecordingFiles();
    expect((await fileRows()).files).toHaveLength(1);
  });

  /** The playlist of the recording, and the URL it was fetched from. */
  const recordingPlaylist = async () => {
    const session = await admin.request("POST", "/api/playback/sessions", {
      source: { _tag: "Recording", recordingId },
      capabilities: {
        video: [],
        audio: ["aac"],
        audioPassthrough: [],
        hdr: false,
        canDeinterlace: true,
      },
      quality: { _tag: "Auto" },
    });
    expect(session.status).toBe(200);
    const media = await fetchMedia(
      (session.json as { playlistUrl: string }).playlistUrl,
      server.url,
    );
    return { playlistUrl: media.url, playlist: media.body };
  };

  it("marks where a recording switches from the cache to its file", async () => {
    // The cache let the later half go; the file may have moved its timestamps.
    await server.run(
      server.db.write
        .update(segments)
        .set({ evicted: true })
        .where(and(eq(segments.captureId, "capture-1"), gte(segments.sequence, 2))),
    );
    const { playlist } = await recordingPlaylist();
    const lines = playlist.split("\n");
    const marker = lines.indexOf("#EXT-X-DISCONTINUITY");
    expect(lines.filter((line) => line === "#EXT-X-DISCONTINUITY")).toHaveLength(1);
    expect(lines.slice(marker).find((line) => line.startsWith("../../seg/"))).toMatch(
      /^\.\.\/\.\.\/seg\/capture-1\/2\.ts/u,
    );
  });

  it("plays a segment from the recording's file once the cache let it go", async () => {
    // What retention does once the recording has its file.
    rmSync(directory, { recursive: true, force: true });
    await server.run(
      server.db.write
        .update(segments)
        .set({ evicted: true })
        .where(eq(segments.captureId, "capture-1")),
    );
    const { playlistUrl, playlist } = await recordingPlaylist();
    const links = playlist.split("\n").filter((line) => line.startsWith("../../seg/"));
    expect(links).toHaveLength(segmentCount);

    const second = await fetch(new URL(links[1] ?? "", playlistUrl));
    expect(second.status).toBe(200);
    expect(Buffer.from(await second.arrayBuffer())).toEqual(bytesOf(1));

    const part = await fetch(new URL(links[2] ?? "", playlistUrl), {
      headers: { range: "bytes=10-19" },
    });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 10-19/${segmentBytes}`);
    expect(Buffer.from(await part.arrayBuffer())).toEqual(bytesOf(2).subarray(10, 20));
  });

  it("finishes a rename a stop interrupted, and deletes writes that never finished", async () => {
    // Stopped after indexing, before the rename.
    renameSync(file, `${file}.part`);
    // Stopped while writing another one.
    const stray = join(server.root, "recordings", "Other", "Half.ts.part");
    mkdirSync(dirname(stray), { recursive: true });
    writeFileSync(stray, "half");
    await server.writeRecordingFiles();
    expect(existsSync(file)).toBe(true);
    expect(existsSync(`${file}.part`)).toBe(false);
    expect(existsSync(dirname(stray))).toBe(false);
  });

  it("deletes the file, and the folder it leaves empty, with its recording", async () => {
    await server.run(server.db.write.delete(recordings).where(eq(recordings.id, recordingId)));
    await server.writeRecordingFiles();
    expect(existsSync(file)).toBe(false);
    expect(existsSync(dirname(file))).toBe(false);
    expect(await fileRows()).toEqual({ files: [], placed: [] });
  });
});
