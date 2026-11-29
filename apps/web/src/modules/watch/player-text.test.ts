import { describe, expect, it } from "vitest";
import { type PlaybackRung, rungPlaying } from "@slipstream/domain";
import { detailRows, qualityLabel } from "./player-text.ts";

const original: PlaybackRung = {
  plan: {
    decision: "direct",
    reasons: [],
    quality: "original",
    video: { _tag: "Copy" },
    audio: { _tag: "Copy", trackIndex: 0 },
  },
  bandwidthKbps: 17_000,
  averageBandwidthKbps: 10_000,
  width: 1920,
  height: 1080,
};

const medium: PlaybackRung = {
  plan: {
    decision: "video",
    reasons: ["bandwidth"],
    quality: "medium",
    video: {
      _tag: "Encode",
      codec: "h264",
      encoder: "software",
      rateControl: "vbr",
      bitrateKbps: 3872,
      width: 1280,
      height: 720,
      fps: 25,
    },
    audio: { _tag: "Copy", trackIndex: 0 },
  },
  bandwidthKbps: 7700,
  averageBandwidthKbps: 4240,
  width: 1280,
  height: 720,
};

describe("the quality pill", () => {
  it("names the rung the player adapted to while the quality is automatic", () => {
    const rungs = [original, medium];
    expect(qualityLabel("auto", rungPlaying(rungs, 7_700_000))).toBe("Default · 720p");
    expect(qualityLabel("auto", rungPlaying(rungs, 17_000_000))).toBe("Default · 1080p");
    // A pinned quality is what it says; before the player reports, the choice alone.
    expect(qualityLabel("4000", medium)).toBe(qualityLabel("4000", undefined));
    expect(qualityLabel("auto", undefined)).toBe("Default");
  });
});

describe("the Info rows", () => {
  it("say how the rung playing is delivered, and nothing for the original", () => {
    const base = { audio: undefined, videoSize: { width: 1280, height: 720 }, speed: 1 };
    const converted = detailRows({ ...base, plan: medium.plan });
    expect(converted.at(-1)?.value).toContain("the connection is too slow");
    expect(detailRows({ ...base, plan: original.plan })).toHaveLength(2);
  });
});
