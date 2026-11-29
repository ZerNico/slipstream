/**
 * Adaptive bitrate through the real server: a session's URL is a multivariant playlist listing
 * its ladder with honest attributes, the rungs it offers follow the quality, the network and
 * the device, every rung's media playlist runs on the same segments, and the picture
 * conversion limit follows the rung a player fetches. The segments are filler bytes (their
 * index says how big they were), so conversions fail here; what is tested is which rung is
 * served and who holds a place.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DateTime, Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeStreamInfo } from "../src/db/codec.ts";
import { captures, segments } from "../src/db/schema.ts";
import { Browser, startTestServer, type TestServer } from "./harness.ts";
import { rungUris } from "./support.ts";

let server: TestServer;
let admin: Browser;
let channelId: string;
let seededFrom: number;
const fillerBytes = 1000;

/** What the index says each segment weighed: 10 Mbit/s on average over six seconds, one peak. */
const indexedBytes = [7_500_000, 7_500_000, 12_750_000, 6_000_000, 3_750_000];
const averageKbps = Math.ceil(
  (indexedBytes.reduce((sum, bytes) => sum + bytes, 0) * 8) / (indexedBytes.length * 6000),
);
const peakKbps = Math.ceil((12_750_000 * 8) / 6000);

/** arte HD: 1080i25 H.264 High@4.0 with AAC stereo. */
const arte = storeStreamInfo({
  container: "mpegts",
  video: {
    codec: "h264",
    profile: "High",
    level: "40",
    width: 1920,
    height: 1080,
    fps: 25,
    interlaced: true,
  },
  audio: [{ codec: "aac", profile: "LC", channels: 2, bitrateKbps: 128 }],
  bitrateKbps: 10_000,
  probedAt: DateTime.makeUnsafe(0),
});

/** A TV box: decodes H.264 and AAC, deinterlaces. */
const box = {
  video: [{ codec: "h264", profiles: [], maxWidth: 1920, maxHeight: 1080 }],
  audio: ["aac"],
  audioPassthrough: [],
  hdr: false,
  canDeinterlace: true,
  audioTrackSelection: true,
};

beforeAll(async () => {
  server = await startTestServer();
  admin = new Browser(server.url);
  await admin.request("POST", "/api/auth/setup", {
    username: "admin",
    displayName: "Admin",
    password: "correct horse battery staple",
  });
  const channel = await admin.request("POST", "/api/channels", {
    name: "arte",
    favourite: false,
    hidden: false,
  });
  channelId = (channel.json as { id: string }).id;
  // Two capture runs (a reconnect after the third segment), so playlists have a discontinuity.
  const directory = join(server.root, "data", "arte");
  mkdirSync(directory, { recursive: true });
  seededFrom = Date.now() - indexedBytes.length * 6000;
  const rows = indexedBytes.map((bytes, sequence) => {
    const path = `seg-${sequence}.ts`;
    writeFileSync(join(directory, path), Buffer.alloc(fillerBytes, sequence));
    return {
      captureId: "arte",
      sequence,
      runId: sequence < 3 ? "run-1" : "run-2",
      startMs: seededFrom + sequence * 6000,
      durationMs: 6000,
      bytes,
      path,
    };
  });
  await server.run(
    Effect.gen(function* () {
      yield* server.db.write.insert(captures).values({
        id: "arte",
        channelId,
        sourceStreamId: "stream-arte",
        streamInfo: arte,
        startedAt: seededFrom,
        state: "running",
        stats: { bytes: 0, segments: indexedBytes.length, reconnects: 1 },
        directory,
      });
      yield* server.db.write.insert(segments).values(rows);
    }),
  );
});

afterAll(async () => {
  await server?.close();
});

interface Answer {
  readonly id: string;
  readonly playlistUrl: string;
  readonly rungs?: ReadonlyArray<{
    readonly bandwidthKbps: number;
    readonly averageBandwidthKbps: number;
    readonly plan: { readonly quality: string; readonly reasons: ReadonlyArray<string> };
  }>;
}

const range = () => ({
  _tag: "Range",
  channelId,
  range: {
    start: new Date(seededFrom).toISOString(),
    end: new Date(seededFrom + indexedBytes.length * 6000).toISOString(),
  },
});

const open = async (extra: object = {}) => {
  const created = await admin.request("POST", "/api/playback/sessions", {
    source: { _tag: "Live", channelId },
    capabilities: box,
    quality: { _tag: "Auto" },
    network: "lan",
    ...extra,
  });
  expect(created.status).toBe(200);
  return created.json as Answer;
};

const end = async (answer: Answer) =>
  expect((await admin.request("DELETE", `/api/playback/sessions/${answer.id}`)).status).toBe(204);

/** A session's multivariant playlist: each rung's attributes and media playlist URL. */
const masterOf = async (answer: Answer) => {
  const url = new URL(answer.playlistUrl, server.url);
  const response = await fetch(url);
  expect(response.status).toBe(200);
  const body = await response.text();
  const attributes = body
    .split("\n")
    .filter((line) => line.startsWith("#EXT-X-STREAM-INF:"))
    .map((line) => line.slice("#EXT-X-STREAM-INF:".length));
  const uris = rungUris(body);
  return {
    body,
    entries: uris.map((uri, index) => ({
      name: uri.split("?")[0] ?? "",
      url: new URL(uri, url),
      attributes: attributes[index] ?? "",
    })),
  };
};

const names = async (answer: Answer) => (await masterOf(answer)).entries.map((e) => e.name);

/** A media playlist with every URI cut to its path: what must match across rungs. */
const shape = async (url: URL) => {
  const body = await (await fetch(url)).text();
  return body.split("\n").map((line) => line.split("?")[0] ?? line);
};

describe("the multivariant playlist", () => {
  it("lists the original first at home, then the converted rungs, with honest attributes", async () => {
    const session = await open();
    const { body, entries } = await masterOf(session);
    expect(body.startsWith("#EXTM3U\n#EXT-X-VERSION:3\n")).toBe(true);
    expect(entries.map((entry) => entry.name)).toEqual([
      "original.m3u8",
      "h264-software-vbr-7872-1920-1080-50000-field_copy.m3u8",
      "h264-software-vbr-3872-1280-720-25000-frame_copy.m3u8",
      "h264-software-vbr-1872-960-540-25000-frame_copy.m3u8",
    ]);
    // The original as its segments measured; converted rungs from their encoder's caps.
    expect(entries[0]?.attributes).toBe(
      `BANDWIDTH=${peakKbps * 1000},AVERAGE-BANDWIDTH=${averageKbps * 1000},CODECS="avc1.640028,mp4a.40.2",RESOLUTION=1920x1080,FRAME-RATE=25.000`,
    );
    expect(entries[1]?.attributes).toMatch(
      /^BANDWIDTH=\d+,AVERAGE-BANDWIDTH=8480000,CODECS="avc1\.64002A,mp4a\.40\.2",RESOLUTION=1920x1080,FRAME-RATE=50\.000$/u,
    );
    expect(entries[3]?.attributes).toContain('CODECS="avc1.64001F,mp4a.40.2",RESOLUTION=960x540');
    // The answer's rungs are the playlist's, in its order.
    const declared = entries.map((entry) => Number(/BANDWIDTH=(\d+)/u.exec(entry.attributes)?.[1]));
    expect(session.rungs?.map((rung) => rung.bandwidthKbps * 1000)).toEqual(declared);
    expect(declared).toEqual(declared.toSorted((a, b) => b - a));
    await end(session);
  });

  it("starts away at High and on mobile data at Medium", async () => {
    const away = await open({ network: "remote" });
    expect(await names(away)).toEqual([
      "h264-software-vbr-7872-1920-1080-50000-field_copy.m3u8",
      "h264-software-vbr-3872-1280-720-25000-frame_copy.m3u8",
      "h264-software-vbr-1872-960-540-25000-frame_copy.m3u8",
    ]);
    await end(away);
    const mobile = await open({ network: "mobile" });
    expect(mobile.rungs?.map((rung) => rung.plan.quality)).toEqual(["medium", "dataSaver"]);
    expect(mobile.rungs?.[0]?.plan.reasons).toEqual(["mobileData"]);
    await end(mobile);
  });

  it("offers one rung for a pinned quality or the original", async () => {
    const pinned = await open({ quality: { _tag: "Bitrate", kbps: 4000 } });
    expect(await names(pinned)).toEqual(["h264-software-vbr-3872-1280-720-25000-frame_copy.m3u8"]);
    // Pinning another quality is a session update, and another ladder at another URL.
    const original = await admin.request("PATCH", `/api/playback/sessions/${pinned.id}`, {
      quality: { _tag: "Original" },
    });
    const updated = original.json as Answer;
    expect(updated.playlistUrl).not.toBe(pinned.playlistUrl);
    expect(await names(updated)).toEqual(["original.m3u8"]);
    // An update that changes nothing keeps the URL the player has.
    const again = await admin.request("PATCH", `/api/playback/sessions/${pinned.id}`, {
      quality: { _tag: "Original" },
    });
    expect((again.json as Answer).playlistUrl).toBe(updated.playlistUrl);
    await end(pinned);
  });

  it("converts every rung for a device that cannot play the picture", async () => {
    const session = await open({ capabilities: { ...box, video: [], canDeinterlace: false } });
    const listed = await names(session);
    expect(listed).toHaveLength(4);
    expect(listed).not.toContain("original.m3u8");
    expect(
      session.rungs?.every((rung) => rung.plan.reasons.includes("videoCodecUnsupported")),
    ).toBe(true);
    await end(session);
  });
});

/** A source of each kind over the seeded segments; a recording is made for it. */
const sourceFor = async (kind: "Live" | "Range" | "Recording") => {
  if (kind === "Live") return { _tag: "Live", channelId };
  if (kind === "Range") return range();
  const created = await admin.request("POST", "/api/recordings", {
    _tag: "Manual",
    channelId,
    range: {
      start: new Date(seededFrom).toISOString(),
      end: new Date(Date.now() + 3_600_000).toISOString(),
    },
    title: "arte journal",
  });
  return { _tag: "Recording", recordingId: (created.json as { id: string }).id };
};

describe("rung alignment", () => {
  for (const source of ["Live", "Range", "Recording"] as const) {
    it(`renders every rung of a ${source.toLowerCase()} session on the same segments`, async () => {
      const session = await open({ source: await sourceFor(source) });
      const { entries } = await masterOf(session);
      expect(entries.length).toBeGreaterThan(1);
      const shapes = await Promise.all(entries.map((entry) => shape(entry.url)));
      const [first, ...others] = shapes;
      // Same segments, sequence numbers, discontinuities, program date times and window.
      expect(first).toContain("#EXT-X-DISCONTINUITY");
      expect(first?.filter((line) => line.startsWith("../../seg/"))).toHaveLength(
        indexedBytes.length,
      );
      for (const other of others) expect(other).toEqual(first);
      await end(session);
    });
  }
});

const settings = async (pictureConversions: string) => {
  const current = (await admin.request("GET", "/api/settings/playback")).json as object;
  const saved = await admin.request("PUT", "/api/settings/playback", {
    ...current,
    pictureConversions,
  });
  expect(saved.status).toBe(200);
};

/** Fetches the first segment of a session's rung `index`; the response's status and bytes. */
const fetchSegment = async (answer: Answer, index: number) => {
  const { entries } = await masterOf(answer);
  const media = entries[index]?.url;
  if (media === undefined) throw new Error(`no rung ${index}`);
  const body = await (await fetch(media)).text();
  const link = body.split("\n").find((line) => line.startsWith("../../seg/"));
  const response = await fetch(new URL(link ?? "", media));
  return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()) };
};

describe("the picture conversion limit", () => {
  it("follows the rung a player fetches, and gives the original when no place is free", async () => {
    await settings("1");
    try {
      // Away, every rung converts: the session holds the one place from the start.
      const first = await open({ source: range(), network: "remote" });
      expect(await names(first)).toHaveLength(3);
      // Another such session finds no place, and its device plays the original: it gets that.
      const second = await open({ source: range(), network: "remote" });
      expect(await names(second)).toEqual(["original.m3u8"]);
      await end(second);
      // The first steps down a rung: its place moves with it, it never takes a second one.
      await fetchSegment(first, 1);
      const third = await open({ source: range(), network: "remote" });
      expect(await names(third)).toEqual(["original.m3u8"]);
      await end(third);
      // At home the ladder starts on the original and takes a place only for a converted rung:
      // none is free, so a converted rung's segment comes as the stored original.
      const home = await open({ source: range() });
      expect((await names(home))[0]).toBe("original.m3u8");
      const fallback = await fetchSegment(home, 2);
      expect(fallback.status).toBe(200);
      expect(fallback.bytes).toEqual(Buffer.alloc(fillerBytes, 0));
      await end(home);
      // Once the first ends its place is free again.
      await end(first);
      const fourth = await open({ source: range(), network: "remote" });
      expect(await names(fourth)).toHaveLength(3);
      await end(fourth);
    } finally {
      await settings("unlimited");
    }
  });
});
