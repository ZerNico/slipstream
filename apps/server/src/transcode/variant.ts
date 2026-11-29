/**
 * A conversion variant: what ffmpeg does to the video and the audio of every segment of a
 * converting rung of a session's ladder (a plan's video and audio), as a short, URL-safe name.
 * The name is the rung's media playlist (`/hls/live/<channel>/<variant>.m3u8`) and sits in its
 * signed segment tokens, and names the converted segments' cache directory. A rung that converts
 * nothing has no variant and plays the original segments (`original.m3u8`).
 *
 *     copy_aac-0-2-192                          video copied, audio track 0 to stereo AAC 192k
 *     copy_track-1                              video copied, only audio track 1 (copied)
 *     h264-qsv-cqp-4000-1280-720-50000-field_copy  video to 720p50 H.264 on Quick Sync
 */
import { createHash } from "node:crypto";
import type {
  AudioPlan,
  DeinterlaceMode,
  Encoder,
  RateControl,
  TranscodePlan,
  VideoPlan,
} from "@slipstream/domain";

/** The part of a plan that decides the bytes of a converted segment. */
export interface Variant {
  readonly video: VideoPlan;
  readonly audio: AudioPlan;
}

const encoders: ReadonlyArray<Encoder> = ["software", "qsv", "vaapi", "nvenc"];
const rateControls: ReadonlyArray<RateControl> = ["vbr", "cbr", "cqp"];
const deinterlaceModes: ReadonlyArray<DeinterlaceMode> = ["field", "frame"];

const videoName = (video: VideoPlan): string => {
  switch (video._tag) {
    case "None":
      return "none";
    case "Copy":
      return "copy";
    case "Encode":
      return [
        video.codec,
        video.encoder,
        video.rateControl,
        video.bitrateKbps,
        video.width,
        video.height,
        Math.round(video.fps * 1000),
        video.deinterlace ?? "p",
      ].join("-");
  }
};

const audioName = (audio: AudioPlan): string => {
  switch (audio._tag) {
    case "None":
      return "none";
    case "Copy":
      return "copy";
    case "CopyTrack":
      return `track-${audio.trackIndex}`;
    case "Encode":
      return [audio.codec, audio.trackIndex, audio.channels, audio.bitrateKbps].join("-");
  }
};

/**
 * Whether a plan changes anything per segment: it converts a track, or keeps only one audio
 * track (direct plans and plain repackaging do not).
 */
export const converts = (variant: Variant): boolean =>
  variant.video._tag === "Encode" ||
  variant.audio._tag === "Encode" ||
  variant.audio._tag === "CopyTrack";

/** The variant name of a plan; `undefined` when it converts nothing. */
export const variantName = (plan: Pick<TranscodePlan, "video" | "audio">): string | undefined =>
  converts(plan) ? `${videoName(plan.video)}_${audioName(plan.audio)}` : undefined;

const int = (text: string | undefined, min: number): number | undefined => {
  if (text === undefined || !/^\d{1,9}$/.test(text)) return undefined;
  const value = Number(text);
  return value >= min ? value : undefined;
};

const parseVideo = (text: string): VideoPlan | undefined => {
  if (text === "none") return { _tag: "None" };
  if (text === "copy") return { _tag: "Copy" };
  const [codec, encoder, rateControl, kbps, width, height, fps, deinterlace, ...rest] =
    text.split("-");
  const bitrateKbps = int(kbps, 1);
  const w = int(width, 2);
  const h = int(height, 2);
  const milli = int(fps, 1);
  const enc = encoders.find((candidate) => candidate === encoder);
  const rc = rateControls.find((candidate) => candidate === rateControl);
  const mode = deinterlaceModes.find((candidate) => candidate === deinterlace);
  if (
    codec !== "h264" ||
    rest.length > 0 ||
    enc === undefined ||
    rc === undefined ||
    bitrateKbps === undefined ||
    w === undefined ||
    h === undefined ||
    milli === undefined ||
    (mode === undefined && deinterlace !== "p")
  ) {
    return undefined;
  }
  return {
    _tag: "Encode",
    codec,
    encoder: enc,
    rateControl: rc,
    bitrateKbps,
    width: w,
    height: h,
    fps: milli / 1000,
    ...(mode === undefined ? {} : { deinterlace: mode }),
  };
};

const parseAudio = (text: string): AudioPlan | undefined => {
  if (text === "none") return { _tag: "None" };
  // A copied audio keeps every track; the index only matters for a converted one.
  if (text === "copy") return { _tag: "Copy", trackIndex: 0 };
  const picked = /^track-(\d{1,3})$/u.exec(text)?.[1];
  if (picked !== undefined) return { _tag: "CopyTrack", trackIndex: Number(picked) };
  const [codec, track, channels, kbps, ...rest] = text.split("-");
  const trackIndex = int(track, 0);
  const count = int(channels, 1);
  const bitrateKbps = int(kbps, 1);
  if (
    codec !== "aac" ||
    rest.length > 0 ||
    trackIndex === undefined ||
    count === undefined ||
    count > 2 ||
    bitrateKbps === undefined
  ) {
    return undefined;
  }
  return { _tag: "Encode", trackIndex, codec, channels: count, bitrateKbps };
};

/** The variant a name stands for; `undefined` for anything `variantName` does not write. */
export const parseVariant = (name: string): Variant | undefined => {
  const [video, audio, ...rest] = name.split("_");
  if (video === undefined || audio === undefined || rest.length > 0) return undefined;
  const parsed = { video: parseVideo(video), audio: parseAudio(audio) };
  if (parsed.video === undefined || parsed.audio === undefined) return undefined;
  const variant = { video: parsed.video, audio: parsed.audio };
  return converts(variant) && variantName(variant) === name ? variant : undefined;
};

/**
 * The media playlist name of the rung that plays the stored segments as they are
 * (`/hls/live/<channel>/original.m3u8`); every other rung is named by its variant.
 */
export const ORIGINAL_RUNG = "original";

/** A rung's media playlist name: its variant, or {@link ORIGINAL_RUNG}. */
export const rungName = (plan: Pick<TranscodePlan, "video" | "audio">): string =>
  variantName(plan) ?? ORIGINAL_RUNG;

/** What a multivariant playlist's name starts with (`/hls/live/<channel>/ladder-<id>.m3u8`). */
export const LADDER_PREFIX = "ladder-";

/**
 * A ladder's multivariant playlist name: the same rungs give the same name, so an update that
 * changes nothing answers with the URL the player has, and another ladder is another URL.
 */
export const ladderName = (rungs: ReadonlyArray<string>): string =>
  `${LADDER_PREFIX}${createHash("sha256").update(rungs.join("\n")).digest("base64url").slice(0, 12)}`;
