/**
 * Playback sessions outlive the server process: they are stored, so after a restart a player
 * that reloads its multivariant playlist still gets a ladder (decided again), and the client can
 * still update or end its session. Sessions nobody ended are ended once unused for a day, where
 * any playlist request of the session counts as use (a recording's or a range's too), and ending
 * them lets go of their picture place. A session dies with its sign-in.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { storeStreamInfo } from "../src/db/codec.ts";
import { captures, playbackSessions, segments } from "../src/db/schema.ts";
import { Playback, SESSION_IDLE_MILLIS } from "../src/playback/service.ts";
import { Transcoder } from "../src/transcode/service.ts";
import { Browser, startTestServer, type TestServer } from "./harness.ts";
import { fetchMedia, rungUris } from "./support.ts";

const segmentBytes = 1000;
const segmentCount = 5;

/** Plays as it is on a device that decodes AAC and no picture. */
const audioInfo = storeStreamInfo({
  container: "mpegts",
  audio: [{ codec: "aac", channels: 2 }],
  probedAt: DateTime.makeUnsafe(0),
});

/** An H.264 picture: a device that decodes no picture gets every rung converted. */
const pictureInfo = storeStreamInfo({
  container: "mpegts",
  video: {
    codec: "h264",
    profile: "High",
    level: "40",
    width: 1920,
    height: 1080,
    fps: 25,
    interlaced: false,
  },
  audio: [{ codec: "aac", channels: 2 }],
  probedAt: DateTime.makeUnsafe(0),
});

const capabilities = {
  video: [],
  audio: ["aac"],
  audioPassthrough: [],
  hdr: false,
  canDeinterlace: true,
};

const servers: TestServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

/** Signs the admin in again. */
const signIn = async (admin: Browser) => {
  const login = await admin.request("POST", "/api/auth/login", {
    username: "admin",
    password: "correct horse battery staple",
  });
  expect(login.status).toBe(200);
};

/** A server with an admin and a channel whose stopped capture wrote five segments. */
const setUp = async (info: typeof audioInfo = audioInfo) => {
  const server = await startTestServer();
  servers.push(server);
  const admin = new Browser(server.url);
  await admin.request("POST", "/api/auth/setup", {
    username: "admin",
    displayName: "Admin",
    password: "correct horse battery staple",
  });
  const { channelId, start } = await seedChannel(server, admin, "Sport", info);
  return { server, admin, channelId, start };
};

/** A channel whose stopped capture wrote five six-second segments up to now. */
const seedChannel = async (
  server: TestServer,
  admin: Browser,
  name: string,
  info: typeof audioInfo,
) => {
  const channel = await admin.request("POST", "/api/channels", {
    name,
    favourite: false,
    hidden: false,
  });
  const channelId = (channel.json as { id: string }).id;
  const captureId = `capture-${channelId}`;
  const directory = join(server.root, "data", captureId);
  mkdirSync(directory, { recursive: true });
  const start = Date.now() - segmentCount * 6000;
  for (let sequence = 0; sequence < segmentCount; sequence += 1) {
    writeFileSync(join(directory, `seg-${sequence}.ts`), Buffer.alloc(segmentBytes, sequence));
  }
  await server.run(
    Effect.gen(function* () {
      yield* server.db.write.insert(captures).values({
        id: captureId,
        channelId,
        sourceStreamId: `stream-${channelId}`,
        streamInfo: info,
        startedAt: start,
        endedAt: start + segmentCount * 6000,
        state: "stopped",
        stats: { bytes: segmentBytes * segmentCount, segments: segmentCount, reconnects: 0 },
        directory,
      });
      yield* server.db.write.insert(segments).values(
        Array.from({ length: segmentCount }, (_, sequence) => ({
          captureId,
          sequence,
          runId: `run-${channelId}`,
          startMs: start + sequence * 6000,
          durationMs: 6000,
          bytes: segmentBytes,
          path: `seg-${sequence}.ts`,
        })),
      );
    }).pipe(Effect.orDie),
  );
  return { channelId, start };
};

const rangeOf = (start: number) => ({
  start: new Date(start).toISOString(),
  end: new Date(start + segmentCount * 6000).toISOString(),
});

const createSession = async (admin: Browser, source: unknown) => {
  const created = await admin.request("POST", "/api/playback/sessions", {
    source,
    capabilities,
    quality: { _tag: "Auto" },
  });
  expect(created.status).toBe(200);
  return created.json as { id: string; playlistUrl: string };
};

/** The multivariant playlist of a session as a player reloads it. */
const master = async (server: TestServer, playlistUrl: string) => {
  const response = await fetch(new URL(playlistUrl, server.url));
  return { status: response.status, body: await response.text() };
};

describe("playback sessions across a restart", () => {
  it("still answers a session's multivariant playlist, its updates and its end", async () => {
    const { server, admin, channelId, start } = await setUp();
    const range = await createSession(admin, {
      _tag: "Range",
      channelId,
      range: rangeOf(start),
    });
    const live = await createSession(admin, { _tag: "Live", channelId });
    const before = await master(server, range.playlistUrl);
    expect(before.status).toBe(200);

    await server.stop();
    const restarted = await startTestServer({}, { root: server.root });
    servers.splice(servers.indexOf(server), 1, restarted);

    // The player reloads the URL it has (error recovery, back from the background).
    const after = await master(restarted, range.playlistUrl);
    expect(after.status).toBe(200);
    expect(rungUris(after.body).map((uri) => uri.split("?")[0])).toEqual(["original.m3u8"]);
    const media = await fetchMedia(range.playlistUrl, restarted.url);
    expect(media.status).toBe(200);
    expect(media.body.split("\n").filter((line) => line.startsWith("../../seg/"))).toHaveLength(
      segmentCount,
    );
    expect((await master(restarted, live.playlistUrl)).status).toBe(200);

    // The client still updates and ends its session, signed in as before.
    const client = new Browser(restarted.url);
    for (const [name, value] of admin.cookies) client.cookies.set(name, value);
    const updated = await client.request("PATCH", `/api/playback/sessions/${range.id}`, {});
    expect(updated.status).toBe(200);
    expect((updated.json as { playlistUrl: string }).playlistUrl).toBe(range.playlistUrl);
    expect((await client.request("DELETE", `/api/playback/sessions/${range.id}`)).status).toBe(204);
    expect((await master(restarted, range.playlistUrl)).status).toBe(404);
  });

  it("ends a session with its sign-in", async () => {
    const { server, admin, channelId, start } = await setUp();
    const range = await createSession(admin, {
      _tag: "Range",
      channelId,
      range: rangeOf(start),
    });
    const stored = () =>
      server.run(
        server.db.read
          .select({ id: playbackSessions.id })
          .from(playbackSessions)
          .where(eq(playbackSessions.id, range.id))
          .pipe(Effect.orDie),
      );
    const live = await createSession(admin, { _tag: "Live", channelId });
    const playback = server.service(Playback);
    expect(await stored()).toHaveLength(1);
    expect((await admin.request("POST", "/api/auth/logout")).status).toBe(204);
    expect(await stored()).toHaveLength(0);
    expect((await master(server, range.playlistUrl)).status).toBe(403);

    // The next prune ends what memory still had of them, the live capture hold included.
    await server.run(playback.prune);
    const open = await server.run(playback.liveSessions);
    expect(open.map((session) => session.id)).not.toContain(live.id);

    // Signed in again, the old session stays ended.
    await signIn(admin);
    const update = await admin.request("PATCH", `/api/playback/sessions/${range.id}`, {});
    expect(update.status).toBe(404);
  });
});

describe("unused playback sessions", () => {
  it("ends those unused for a day, where a recording's playlist request counts as use", async () => {
    const { server, admin, channelId, start } = await setUp();
    const recording = await admin.request("POST", "/api/recordings", {
      _tag: "Manual",
      channelId,
      range: {
        start: new Date(start).toISOString(),
        end: new Date(Date.now() + 3_600_000).toISOString(),
      },
      title: "Big race",
    });
    expect(recording.status).toBe(200);
    const recordingId = (recording.json as { id: string }).id;
    const watched = await createSession(admin, { _tag: "Recording", recordingId });
    const forgotten = await createSession(admin, {
      _tag: "Range",
      channelId,
      range: rangeOf(start),
    });
    const playback = server.service(Playback);

    // Paused for most of a day, then the player reloads its playlist.
    server.advance(SESSION_IDLE_MILLIS - 4 * 3_600_000);
    expect((await master(server, watched.playlistUrl)).status).toBe(200);
    server.advance(5 * 3_600_000);
    await server.run(playback.prune);

    expect((await master(server, watched.playlistUrl)).status).toBe(200);
    expect((await master(server, forgotten.playlistUrl)).status).toBe(404);
  });

  it("lets go of an ended session's picture place", async () => {
    const { server, admin, channelId, start } = await setUp(pictureInfo);
    const converted = await createSession(admin, {
      _tag: "Range",
      channelId,
      range: rangeOf(start),
    });
    const transcoder = server.service(Transcoder);
    // Every rung converts the picture: the session holds a place from the start.
    expect(await server.run(transcoder.holders)).toContain(converted.id);

    server.advance(SESSION_IDLE_MILLIS + 60_000);
    await server.run(server.service(Playback).prune);
    expect(await server.run(transcoder.holders)).not.toContain(converted.id);
    expect((await master(server, converted.playlistUrl)).status).toBe(404);
  });
});
