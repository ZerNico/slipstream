import { describe, expect, it } from "vitest";
import {
  decideLadder,
  h264Level,
  h264LevelName,
  type PlaybackRung,
  rungOf,
  rungPlaying,
} from "../src/ladder.ts";
import type { MediaCapabilities, StreamInfo } from "../src/media.ts";
import { softwareOnly, type TranscodeContext } from "../src/transcode.ts";
import { at } from "./test-support.ts";

const probedAt = at("2026-11-29T20:00:00Z");

/** arte HD: 1080i25 H.264 High@4.0 with AAC stereo, about 10 Mbit/s on the wire. */
const arte: StreamInfo = {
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
  audio: [{ codec: "aac", profile: "LC", channels: 2, language: "deu", bitrateKbps: 128 }],
  bitrateKbps: 10_000,
  probedAt,
};

/** A small 720p50 H.264 channel at 3 Mbit/s. */
const small: StreamInfo = {
  container: "mpegts",
  video: {
    codec: "h264",
    profile: "Main",
    level: "32",
    width: 1280,
    height: 720,
    fps: 50,
    interlaced: false,
  },
  audio: [{ codec: "aac", channels: 2, bitrateKbps: 128 }],
  bitrateKbps: 3000,
  probedAt,
};

const hevc: StreamInfo = {
  container: "mpegts",
  video: {
    codec: "hevc",
    profile: "Main 10",
    level: "153",
    width: 3840,
    height: 2160,
    fps: 50,
    interlaced: false,
  },
  audio: [
    { codec: "eac3", channels: 6, language: "eng", bitrateKbps: 640 },
    { codec: "aac", channels: 2, language: "deu", bitrateKbps: 128 },
  ],
  bitrateKbps: 20_000,
  probedAt,
};

/** A Shield on an AV receiver: decodes everything, passes AC3/EAC3 through, deinterlaces. */
const shield: MediaCapabilities = {
  video: [
    { codec: "h264", profiles: [], maxWidth: 3840, maxHeight: 2160 },
    { codec: "hevc", profiles: [], maxWidth: 3840, maxHeight: 2160 },
  ],
  audio: ["aac", "mp2", "mp3"],
  audioPassthrough: ["ac3", "eac3"],
  hdr: true,
  canDeinterlace: true,
  audioTrackSelection: true,
};

const firefox: MediaCapabilities = {
  video: [{ codec: "avc1", profiles: [], maxWidth: 3840, maxHeight: 2160 }],
  audio: ["mp4a", "mp3", "opus"],
  audioPassthrough: [],
  hdr: false,
  canDeinterlace: false,
};

const ladder = (overrides: Partial<TranscodeContext> & Pick<TranscodeContext, "stream">) =>
  decideLadder({
    capabilities: shield,
    quality: { _tag: "Auto" },
    network: "lan",
    hardware: softwareOnly,
    ...overrides,
  });

/** arte's segments as the index measured them: 10 Mbit/s on average, peaks at 17. */
const arteRate = { averageKbps: 10_000, peakKbps: 17_000 };

const heights = (rungs: ReadonlyArray<PlaybackRung>) =>
  rungs.map((rung) =>
    rung.plan.video._tag === "Encode" ? rung.plan.video.height : rung.plan.video._tag,
  );

describe("the adaptive ladder", () => {
  it("offers the original at home and every capped rung below it, best first", () => {
    const rungs = ladder({ stream: arte, sourceRate: arteRate });
    expect(heights(rungs)).toEqual(["Copy", 1080, 720, 540]);
    expect(rungs.map((rung) => rung.plan.quality)).toEqual([
      "original",
      "high",
      "medium",
      "dataSaver",
    ]);
    // Below the default, every rung is there for the bandwidth.
    expect(rungs.slice(1).map((rung) => rung.plan.reasons)).toEqual([
      ["bandwidth"],
      ["bandwidth"],
      ["bandwidth"],
    ]);
    // A converted interlaced picture: one frame per field up to High, per frame below.
    expect(rungs.slice(1).map((rung) => rung.frameRate)).toEqual([50, 25, 25]);
  });

  it("starts away at High and on mobile data at Medium, with the rungs below", () => {
    expect(heights(ladder({ stream: arte, network: "remote" }))).toEqual([1080, 720, 540]);
    const mobile = ladder({ stream: arte, network: "mobile" });
    expect(heights(mobile)).toEqual([720, 540]);
    expect(mobile[0]?.plan.reasons).toEqual(["mobileData"]);
  });

  it("is one rung for a fixed quality or the original", () => {
    const capped = ladder({ stream: arte, quality: { _tag: "Bitrate", kbps: 4000 } });
    expect(heights(capped)).toEqual([720]);
    expect(capped[0]?.plan.reasons).toEqual(["requestedQuality"]);
    const original = ladder({ stream: arte, quality: { _tag: "Original" }, network: "mobile" });
    expect(heights(original)).toEqual(["Copy"]);
  });

  it("leaves out rungs that would not save bandwidth: a small original stands for High and Medium", () => {
    expect(heights(ladder({ stream: small }))).toEqual(["Copy", 540]);
    expect(heights(ladder({ stream: small, network: "remote" }))).toEqual(["Copy", 540]);
  });

  it("offers a copied original in another codec alone: players adapt within one codec", () => {
    expect(heights(ladder({ stream: hevc }))).toEqual(["Copy"]);
    // Away the HEVC original is over the cap, so every rung converts, to H.264.
    expect(heights(ladder({ stream: hevc, network: "remote" }))).toEqual([1080, 720, 540]);
  });

  it("converts every rung for a device that cannot play the original picture", () => {
    const rungs = ladder({ stream: hevc, capabilities: firefox });
    expect(heights(rungs)).toEqual([2160, 1080, 720, 540]);
    expect(rungs.every((rung) => rung.plan.reasons.includes("videoCodecUnsupported"))).toBe(true);
  });

  it("gives every rung the same audio, however it is delivered", () => {
    for (const rungs of [
      ladder({ stream: hevc, capabilities: firefox }),
      ladder({ stream: arte, playbackRate: 1.5 }),
      ladder({ stream: hevc, network: "remote", playbackRate: 2 }),
      ladder({ stream: hevc, network: "remote", audioLanguage: "de", capabilities: firefox }),
    ]) {
      expect(new Set(rungs.map((rung) => JSON.stringify(rung.plan.audio))).size).toBe(1);
    }
    // Passthrough surround while catching up turns stereo on every rung alike.
    const catchUp = ladder({ stream: hevc, network: "remote", playbackRate: 2 });
    expect(catchUp.map((rung) => rung.plan.audio._tag)).toEqual(["Encode", "Encode", "Encode"]);
  });

  it("declares strictly falling bandwidth, the average below the peak", () => {
    for (const rungs of [
      ladder({ stream: arte, sourceRate: arteRate }),
      ladder({ stream: hevc, capabilities: firefox }),
    ]) {
      for (const rung of rungs) {
        expect(rung.averageBandwidthKbps).toBeLessThanOrEqual(rung.bandwidthKbps);
      }
      const peaks = rungs.map((rung) => rung.bandwidthKbps);
      const averages = rungs.map((rung) => rung.averageBandwidthKbps);
      expect(peaks).toEqual(peaks.toSorted((a, b) => b - a));
      expect(averages).toEqual(averages.toSorted((a, b) => b - a));
      expect(new Set(peaks).size).toBe(peaks.length);
    }
  });

  it("takes the original's bandwidth from its measured segments when it has them", () => {
    const rungs = ladder({ stream: arte, sourceRate: { averageKbps: 9000, peakKbps: 12_500 } });
    expect(rungs[0]).toMatchObject({ bandwidthKbps: 12_500, averageBandwidthKbps: 9000 });
    // Without, the probed bitrate and a safe margin for its peak; High (peaking higher than
    // that, though lower on average) then has no place below it, since players order rungs by
    // their peak.
    const unmeasured = ladder({ stream: arte });
    expect(unmeasured[0]).toMatchObject({ bandwidthKbps: 15_000, averageBandwidthKbps: 10_000 });
    expect(heights(unmeasured)).toEqual(["Copy", 720, 540]);
  });

  it("writes a converted rung's bandwidth from its encoder's caps, packaging included", () => {
    const [, high] = ladder({ stream: arte, sourceRate: arteRate });
    // 8000 total: 7872 picture + 128 copied sound; VBR peaks at 1.5x plus a third of its buffer.
    expect(high?.plan.video).toMatchObject({ bitrateKbps: 7872, rateControl: "vbr" });
    expect(high?.averageBandwidthKbps).toBe(Math.ceil(8000 * 1.06));
    expect(high?.bandwidthKbps).toBe(Math.ceil((7872 * (1.5 + 2 / 6) + 128) * 1.06));
  });

  it("names every rung's codecs in RFC 6381, with resolution and frame rate", () => {
    const [original, high, medium] = ladder({ stream: arte, sourceRate: arteRate });
    expect(original).toMatchObject({
      codecs: "avc1.640028,mp4a.40.2",
      width: 1920,
      height: 1080,
      frameRate: 25,
    });
    expect(high).toMatchObject({ codecs: "avc1.64002A,mp4a.40.2", width: 1920, height: 1080 });
    expect(medium?.codecs).toBe("avc1.64001F,mp4a.40.2");
    // Copied HEVC and both sound tracks.
    expect(ladder({ stream: hevc })[0]?.codecs).toBe("hvc1.2.4.L153.B0,ec-3,mp4a.40.2");
    // HE-AAC is told apart.
    const heAac: StreamInfo = { ...small, audio: [{ codec: "aac", profile: "HE-AAC" }] };
    const [plan] = ladder({ stream: heAac });
    expect(rungOf(plan!.plan, heAac, undefined).codecs).toBe("avc1.4D4020,mp4a.40.5");
  });

  it("leaves the codecs out when one of them has no name", () => {
    const mp2: StreamInfo = { ...small, audio: [{ codec: "mp2" }] };
    const [rung] = ladder({ stream: mp2, capabilities: { ...shield, audio: ["mp2"] } });
    expect(rung?.codecs).toBeUndefined();
    expect(rung?.height).toBe(720);
  });

  it("is audio only for radio", () => {
    const radio: StreamInfo = { container: "mpegts", audio: [{ codec: "aac" }], probedAt };
    const rungs = ladder({ stream: radio });
    expect(rungs).toHaveLength(1);
    expect(rungs[0]).toMatchObject({ codecs: "mp4a.40.2" });
    expect(rungs[0]?.height).toBeUndefined();
  });
});

describe("H.264 levels", () => {
  it("picks the lowest level a High-profile picture fits", () => {
    expect(h264Level({ width: 1920, height: 1080, fps: 50, peakKbps: 12_000 })).toBe(42);
    expect(h264Level({ width: 1920, height: 1080, fps: 25, peakKbps: 12_000 })).toBe(40);
    expect(h264Level({ width: 1920, height: 1080, fps: 25, peakKbps: 30_000 })).toBe(41);
    expect(h264Level({ width: 1280, height: 720, fps: 25, peakKbps: 6000 })).toBe(31);
    expect(h264Level({ width: 1280, height: 720, fps: 50, peakKbps: 6000 })).toBe(32);
    expect(h264Level({ width: 960, height: 540, fps: 25, peakKbps: 3000 })).toBe(31);
    expect(h264Level({ width: 3840, height: 2160, fps: 50, peakKbps: 40_000 })).toBe(52);
    expect(h264LevelName(31)).toBe("3.1");
  });
});

describe("the rung playing", () => {
  const rungs = ladder({ stream: arte, sourceRate: arteRate });

  it("is the one whose declared bandwidth the player's variant carries", () => {
    const medium = rungs[2]!;
    expect(rungPlaying(rungs, medium.bandwidthKbps * 1000)).toBe(medium);
    expect(rungPlaying(rungs, rungs[0]!.bandwidthKbps * 1000 + 3)).toBe(rungs[0]);
  });

  it("is the only rung of a one-rung ladder, and unknown before the player says", () => {
    expect(rungPlaying(rungs.slice(0, 1), undefined)).toBe(rungs[0]);
    expect(rungPlaying(rungs, undefined)).toBeUndefined();
    expect(rungPlaying(undefined, 1000)).toBeUndefined();
  });
});
