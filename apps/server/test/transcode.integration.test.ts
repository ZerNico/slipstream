/**
 * Playback conversion with real ffmpeg: the fake source's AC-3 channel (Filmhaus HD), which a
 * browser cannot play. A browser's live session gets a ladder whose rung segments carry AAC and
 * the original H.264, copied packet for packet; the audio timestamps run on without a gap or an
 * overlap across segments; a device that decodes AC-3 gets the original; a range session
 * converts too. Two rungs of one ladder convert the same segment to the same times, so players
 * switch between them at any segment. No ffmpeg is left afterwards.
 */
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { startFakeSource } from "@slipstream/fake-source";
import { describe, expect, it } from "vitest";
import { Browser, startTestServer } from "./harness.ts";
import { rungUris } from "./support.ts";

const run = promisify(execFile);
const available = (binary: string) => spawnSync(binary, ["-version"]).status === 0;
const hasFfmpeg = available("ffmpeg") && available("ffprobe");

const ffmpegChildren = async () => {
  const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid=,comm="]);
  return stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([, ppid, command]) => Number(ppid) === process.pid && command?.endsWith("ffmpeg"))
    .map(([pid]) => Number(pid));
};

/** What Chrome reports: H.264 and AAC, no AC-3. */
const chrome = {
  video: [
    { codec: "h264", profiles: ["high", "main", "baseline"], maxWidth: 1920, maxHeight: 1080 },
  ],
  audio: ["aac", "mp3", "opus"],
  audioPassthrough: [],
  hdr: false,
  canDeinterlace: false,
};

/** A TV that decodes AC-3 itself. */
const tv = { ...chrome, audio: ["aac", "ac3", "eac3"], canDeinterlace: true };

interface Probed {
  readonly streams: ReadonlyArray<{
    readonly codec_type: string;
    readonly codec_name: string;
    readonly sample_rate?: string;
    readonly channels?: number;
    readonly height?: number;
  }>;
  readonly packets: ReadonlyArray<{
    readonly codec_type: string;
    readonly pts: number;
    readonly duration?: number;
  }>;
}

const probe = async (file: string): Promise<Probed> =>
  JSON.parse(
    (
      await run(
        "ffprobe",
        [
          "-v",
          "error",
          "-show_entries",
          "stream=codec_type,codec_name,sample_rate,channels,height:packet=codec_type,pts,duration",
          "-of",
          "json",
          file,
        ],
        { maxBuffer: 64 * 1024 * 1024 },
      )
    ).stdout,
  ) as Probed;

const segmentLines = (playlist: string) =>
  playlist.split("\n").filter((line) => line.includes("seg/"));

/** What a session answers: its multivariant playlist and its ladder's rungs, best first. */
interface Answer {
  readonly id: string;
  readonly playlistUrl: string;
  readonly rungs?: ReadonlyArray<{
    readonly plan: {
      readonly decision: string;
      readonly quality: string;
      readonly reasons: ReadonlyArray<string>;
      readonly video: { readonly _tag: string };
      readonly audio: { readonly _tag: string };
    };
  }>;
}

/** The media playlist URLs a session's multivariant playlist lists, best first. */
const rungUrls = async (base: string, answer: Answer) => {
  const master = new URL(answer.playlistUrl, base);
  return rungUris(await (await fetch(master)).text()).map((uri) => new URL(uri, master));
};

/** The playlist once it lists `count` segments. */
const playlistWith = async (url: URL, count: number) => {
  let text = "";
  await expect
    .poll(
      async () => {
        text = await (await fetch(url)).text();
        return segmentLines(text).length;
      },
      { timeout: 60_000, interval: 1000 },
    )
    .toBeGreaterThanOrEqual(count);
  return text;
};

/** A server with the fake source's channels, signed in as its admin. */
const setUp = async () => {
  const fake = await startFakeSource();
  const server = await startTestServer();
  const scratch = mkdtempSync(join(tmpdir(), "slipstream-transcode-"));
  const admin = new Browser(server.url);
  await admin.request("POST", "/api/auth/setup", {
    username: "admin",
    displayName: "Admin",
    password: "correct horse battery staple",
  });
  const source = await admin.request("POST", "/api/sources", {
    name: "Fake",
    config: {
      _tag: "M3u",
      playlistUrl: `${fake.url}/playlist.m3u`,
      guideUrl: `${fake.url}/epg.xml`,
    },
    refreshIntervalMinutes: 60,
    headers: {},
    guideCleanup: { removeDuplicates: true, rewrites: [] },
    enabled: true,
  });
  await admin.request("POST", `/api/sources/${(source.json as { id: string }).id}/refresh`);
  const channels = (await admin.request("GET", "/api/channels")).json as Array<{
    id: string;
    name: string;
  }>;
  const channel = (name: string) => {
    const found = channels.find((candidate) => candidate.name === name);
    if (found === undefined) throw new Error(`no channel ${name}`);
    return found.id;
  };
  const fetchTo = async (url: URL, name: string) => {
    const response = await fetch(url);
    expect(response.status).toBe(200);
    const file = join(scratch, name);
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    return file;
  };
  const close = async () => {
    await server.close();
    await fake.close();
    rmSync(scratch, { recursive: true, force: true });
  };
  return { server, admin, channel, fetchTo, close };
};

describe.skipIf(!hasFfmpeg)("playback conversion with real ffmpeg", () => {
  it(
    "converts the picture: deinterlaced for a browser, smaller for a low quality, with the audio copied",
    { timeout: 150_000 },
    async () => {
      const { server, admin, channel, fetchTo, close } = await setUp();
      try {
        // 576i for a browser that cannot deinterlace: one frame per field, 50 per second.
        const doku = await admin.request("POST", "/api/playback/sessions", {
          source: { _tag: "Live", channelId: channel("Doku Plus SD") },
          capabilities: chrome,
          quality: { _tag: "Original" },
        });
        const dokuSession = doku.json as Answer;
        expect(dokuSession.rungs).toHaveLength(1);
        expect(dokuSession.rungs?.[0]?.plan).toMatchObject({
          decision: "video",
          reasons: ["interlaced"],
          video: { _tag: "Encode", encoder: "software", deinterlace: "field", height: 576 },
          audio: { _tag: "Copy" },
        });
        const [dokuUrl] = await rungUrls(server.url, dokuSession);
        if (dokuUrl === undefined) throw new Error("no rung");
        const dokuLink = segmentLines(await playlistWith(dokuUrl, 2))[1]!;
        const deinterlaced = await probe(await fetchTo(new URL(dokuLink, dokuUrl), "doku.ts"));
        expect(deinterlaced.streams.find((s) => s.codec_type === "video")?.codec_name).toBe("h264");
        expect(deinterlaced.streams.find((s) => s.codec_type === "audio")?.codec_name).toBe("aac");
        const frames = deinterlaced.packets.filter((p) => p.codec_type === "video").length;
        // Two-second segments: about 100 frames at 50 per second, not 50.
        expect(frames).toBeGreaterThan(80);
        // A 4-core machine (CI) gets one software conversion: end this one before the next.
        await admin.request("DELETE", `/api/playback/sessions/${dokuSession.id}`);

        // 1080p50 at 8 Mbit/s asked for at 2 Mbit/s: 540p H.264, the AAC copied.
        const f1 = await admin.request("POST", "/api/playback/sessions", {
          source: { _tag: "Live", channelId: channel("Sportkanal F1 HD") },
          capabilities: chrome,
          quality: { _tag: "Bitrate", kbps: 2000 },
        });
        const f1Session = f1.json as Answer;
        expect(f1Session.rungs?.[0]?.plan).toMatchObject({
          decision: "video",
          reasons: ["requestedQuality"],
          video: { _tag: "Encode", width: 960, height: 540 },
        });
        const [f1Url] = await rungUrls(server.url, f1Session);
        if (f1Url === undefined) throw new Error("no rung");
        const f1Link = segmentLines(await playlistWith(f1Url, 2))[1]!;
        const small = await probe(await fetchTo(new URL(f1Link, f1Url), "f1.ts"));
        expect(small.streams.find((s) => s.codec_type === "video")).toMatchObject({
          codec_name: "h264",
          height: 540,
        });
        await admin.request("DELETE", `/api/playback/sessions/${f1Session.id}`);
      } finally {
        await close();
      }
      expect(await ffmpegChildren()).toEqual([]);
    },
  );

  it(
    "converts AC-3 to AAC for a browser, copies the picture, and keeps the audio timestamps continuous",
    { timeout: 150_000 },
    async () => {
      const { server, admin, channel, fetchTo, close } = await setUp();
      try {
        const filmhaus = { id: channel("Filmhaus HD") };

        // The browser's session waits for the first segment, then converts the audio only.
        const created = await admin.request("POST", "/api/playback/sessions", {
          source: { _tag: "Live", channelId: filmhaus.id },
          capabilities: chrome,
          quality: { _tag: "Auto" },
        });
        expect(created.status).toBe(200);
        const session = created.json as Answer;
        // At home the original picture heads the ladder; every rung converts the sound alike.
        expect(session.rungs?.[0]?.plan).toMatchObject({
          decision: "audio",
          reasons: ["audioCodecUnsupported"],
          video: { _tag: "Copy" },
          audio: { _tag: "Encode", codec: "aac", channels: 2, bitrateKbps: 192 },
        });
        expect(session.playlistUrl).toContain(`/hls/live/${filmhaus.id}/ladder-`);
        const [liveUrl] = await rungUrls(server.url, session);
        if (liveUrl === undefined) throw new Error("no rung");
        expect(liveUrl.pathname).toBe(`/hls/live/${filmhaus.id}/copy_aac-0-2-192.m3u8`);
        for (const rung of session.rungs ?? []) {
          expect(rung.plan.audio).toMatchObject({ _tag: "Encode", codec: "aac" });
        }

        // Wait for five segments (two seconds each in tests), then take three in a row.
        const playlist = await playlistWith(liveUrl, 5);
        const links = segmentLines(playlist).slice(1, 4);
        expect(links[0]?.startsWith("../../seg/")).toBe(true);
        const converted = await Promise.all(
          links.map((link, index) => fetchTo(new URL(link, liveUrl), `converted-${index}.ts`)),
        );
        const probes = await Promise.all(converted.map(probe));
        for (const probed of probes) {
          const audio = probed.streams.find((stream) => stream.codec_type === "audio");
          expect(probed.streams.find((stream) => stream.codec_type === "video")?.codec_name).toBe(
            "h264",
          );
          expect(audio).toMatchObject({ codec_name: "aac", sample_rate: "48000", channels: 2 });
        }

        // Audio PTS continuity: every AAC frame starts where the one before it ended, across
        // the segment boundaries too.
        const audioPackets = probes.flatMap((probed) =>
          probed.packets.filter((packet) => packet.codec_type === "audio"),
        );
        expect(audioPackets.length).toBeGreaterThan(200);
        const gaps = audioPackets.slice(1).flatMap((packet, index) => {
          const before = audioPackets[index]!;
          const expected = before.pts + (before.duration ?? 1920);
          return packet.pts === expected ? [] : [{ at: index + 1, by: packet.pts - expected }];
        });
        expect(gaps).toEqual([]);

        // A TV that decodes AC-3 gets the original; the converted picture is the same H.264,
        // packet for packet.
        const direct = await admin.request("POST", "/api/playback/sessions", {
          source: { _tag: "Live", channelId: filmhaus.id },
          capabilities: tv,
          quality: { _tag: "Auto" },
        });
        const directSession = direct.json as Answer;
        expect(directSession.rungs?.[0]?.plan).toMatchObject({ decision: "direct" });
        const [directUrl] = await rungUrls(server.url, directSession);
        if (directUrl === undefined) throw new Error("no rung");
        expect(directUrl.pathname).toBe(`/hls/live/${filmhaus.id}/original.m3u8`);
        const directPlaylist = await (await fetch(directUrl)).text();
        const sameSegment = segmentLines(directPlaylist).find((line) =>
          line.startsWith(links[1]!.split("?")[0]!),
        );
        expect(sameSegment).toBeDefined();
        const original = await probe(await fetchTo(new URL(sameSegment!, directUrl), "orig.ts"));
        const videoPts = (probed: Probed) =>
          probed.packets.filter((packet) => packet.codec_type === "video").map((p) => p.pts);
        expect(videoPts(probes[1]!)).toEqual(videoPts(original));
        expect(original.streams.find((stream) => stream.codec_type === "audio")?.codec_name).toBe(
          "ac3",
        );

        // Watching from the start (a range) converts the same way.
        const pdt = playlist
          .split("\n")
          .filter((line) => line.startsWith("#EXT-X-PROGRAM-DATE-TIME:"))
          .map((line) => Date.parse(line.slice("#EXT-X-PROGRAM-DATE-TIME:".length)));
        const range = await admin.request("POST", "/api/playback/sessions", {
          source: {
            _tag: "Range",
            channelId: filmhaus.id,
            range: {
              start: new Date(pdt[0]!).toISOString(),
              end: new Date(pdt[3]!).toISOString(),
            },
          },
          capabilities: chrome,
          quality: { _tag: "Auto" },
        });
        expect(range.status).toBe(200);
        const rangeSession = range.json as Answer;
        const [rangeUrl] = await rungUrls(server.url, rangeSession);
        if (rangeUrl === undefined) throw new Error("no rung");
        expect(rangeUrl.pathname).toBe(`/hls/range/${filmhaus.id}/copy_aac-0-2-192.m3u8`);
        const rangeLink = segmentLines(await (await fetch(rangeUrl)).text())[0];
        expect(rangeLink).toBeDefined();
        const rangeProbe = await probe(await fetchTo(new URL(rangeLink!, rangeUrl), "range.ts"));
        expect(rangeProbe.streams.find((stream) => stream.codec_type === "audio")?.codec_name).toBe(
          "aac",
        );

        // A grant for the original does not open the converted playlist, nor the other way.
        const swapped = new URL(liveUrl);
        swapped.pathname = directUrl.pathname;
        expect((await fetch(swapped)).status).toBe(403);

        for (const id of [session.id, directSession.id, rangeSession.id]) {
          expect((await admin.request("DELETE", `/api/playback/sessions/${id}`)).status).toBe(204);
        }
      } finally {
        await close();
      }
      expect(await ffmpegChildren()).toEqual([]);
    },
  );

  it(
    "follows Simultaneous picture conversions: one refuses a second, no limit admits it",
    { timeout: 150_000 },
    async () => {
      const { admin, channel, close } = await setUp();
      try {
        const playback = (await admin.request("GET", "/api/settings/playback")).json as Record<
          string,
          unknown
        >;
        expect(playback.pictureConversions).toBe("unlimited");
        const limit = async (pictureConversions: string) =>
          expect(
            (
              await admin.request("PUT", "/api/settings/playback", {
                ...playback,
                pictureConversions,
              })
            ).status,
          ).toBe(200);
        const open = async (name: string) =>
          (
            await admin.request("POST", "/api/playback/sessions", {
              source: { _tag: "Live", channelId: channel(name) },
              capabilities: chrome,
              quality: { _tag: "Bitrate", kbps: 2000 },
            })
          ).json as Answer;

        await limit("1");
        const first = await open("Sportkanal F1 HD");
        expect(first.rungs?.[0]?.plan).toMatchObject({ decision: "video" });
        // A second conversion is over the limit: this browser plays the original picture.
        const second = await open("Filmhaus HD");
        expect(second.rungs).toHaveLength(1);
        expect(second.rungs?.[0]?.plan).toMatchObject({ quality: "original" });
        expect(second.rungs?.[0]?.plan.decision).not.toBe("video");

        // Read live: with no limit the same request converts, next to the first.
        await limit("unlimited");
        const third = await open("Filmhaus HD");
        expect(third.rungs?.[0]?.plan).toMatchObject({ decision: "video" });

        for (const session of [first, second, third]) {
          await admin.request("DELETE", `/api/playback/sessions/${session.id}`);
        }
      } finally {
        await close();
      }
      expect(await ffmpegChildren()).toEqual([]);
    },
  );
  it(
    "converts one segment for two rungs to the same times, so players switch at any segment",
    { timeout: 150_000 },
    async () => {
      const { server, admin, channel, fetchTo, close } = await setUp();
      try {
        // 1080p50 H.264 at about 8 Mbit/s away from home: the original (or High, when the
        // test encoder's measured rate lands above High's cap under load) heads Medium and Data
        // saver, all three in 1080p, 720p and 540p.
        const created = await admin.request("POST", "/api/playback/sessions", {
          source: { _tag: "Live", channelId: channel("Sportkanal F1 HD") },
          capabilities: chrome,
          quality: { _tag: "Auto" },
          network: "remote",
        });
        expect(created.status).toBe(200);
        const session = created.json as Answer;
        const qualities = session.rungs?.map((rung) => rung.plan.quality) ?? [];
        expect(["original", "high"]).toContain(qualities[0]);
        expect(qualities.slice(1)).toEqual(["medium", "dataSaver"]);
        const [original, medium, dataSaver] = await rungUrls(server.url, session);
        if (original === undefined || medium === undefined || dataSaver === undefined) {
          throw new Error("expected three rungs");
        }
        await playlistWith(original, 3);
        // Every rung lists the same segments; take the same one from each.
        const lists = await Promise.all(
          [original, medium, dataSaver].map(async (url) =>
            segmentLines(await (await fetch(url)).text()),
          ),
        );
        const paths = lists.map((list) => list.map((line) => line.split("?")[0]));
        expect(paths[1]).toEqual(paths[0]);
        expect(paths[2]).toEqual(paths[0]);
        const index = 1;
        const probes = await Promise.all(
          [original, medium, dataSaver].map(async (url, rung) =>
            probe(await fetchTo(new URL(lists[rung]![index]!, url), `rung-${rung}.ts`)),
          ),
        );
        const heights = probes.map(
          (probed) => probed.streams.find((stream) => stream.codec_type === "video")?.height,
        );
        expect(heights).toEqual([1080, 720, 540]);
        // The same picture times (`-copyts`) and the same sound, frame for frame.
        const times = (probed: Probed, type: string) =>
          probed.packets
            .filter((packet) => packet.codec_type === type)
            .map((packet) => packet.pts)
            .toSorted((a, b) => a - b);
        const [reference, ...others] = probes;
        for (const other of others) {
          expect(times(other, "video")[0]).toBe(times(reference!, "video")[0]);
          expect(times(other, "video")).toHaveLength(times(reference!, "video").length);
          expect(times(other, "audio")).toEqual(times(reference!, "audio"));
        }
        expect((await admin.request("DELETE", `/api/playback/sessions/${session.id}`)).status).toBe(
          204,
        );
      } finally {
        await close();
      }
      expect(await ffmpegChildren()).toEqual([]);
    },
  );
});
