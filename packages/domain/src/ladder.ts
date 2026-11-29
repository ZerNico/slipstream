/**
 * The adaptive ladder of a playback session: the deliveries ("rungs") one multivariant HLS
 * playlist offers, best first, so the player picks the one its bandwidth carries (HLS adaptive
 * bitrate) instead of the server guessing. Pure; the server writes the playlists from it and
 * converts only the rung a player fetches.
 *
 * - **Auto** offers the network default (at home the original, away High, on mobile data
 *   Medium) and every capped rung below it. Players start on the first, the default.
 * - **A fixed cap** or **Original** offers that one delivery alone: pinning a quality is a
 *   server-side cap, not a player setting.
 * - Every rung has the **same audio** (the audio decision does not depend on the quality), so a
 *   switch never changes the sound; and the same segments, so a player can switch at any one.
 * - **One picture codec**: a copied original that is not H.264 (HEVC, MPEG-2) is offered alone,
 *   since ExoPlayer adapts only between tracks of one codec. An H.264 original heads the
 *   converted H.264 rungs.
 * - Each rung must need **less bandwidth** than the one above it; a rung that would not save any
 *   (the original is already small) is left out.
 */
import { Schema } from "effect";
import type { AudioTrack, StreamInfo, VideoTrack } from "./media.ts";
import {
  type AudioPlan,
  audioTracksKbps,
  autoQualityByNetwork,
  decideTranscode,
  normaliseCodec,
  normaliseProfile,
  planForTarget,
  qualityLadder,
  type QualityLevel,
  qualityTarget,
  type RateControl,
  type SourceRate,
  sourceKbpsOf,
  type TranscodeContext,
  TranscodePlan,
  type VideoPlan,
} from "./transcode.ts";

const PositiveInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

/**
 * One rung of a session's ladder, with what its `EXT-X-STREAM-INF` says: the peak and average
 * bandwidth in kbit/s (unique per ladder, so a player's selected variant names its rung), the
 * picture size and frame rate, and the RFC 6381 codecs when every one of them is known.
 */
export const PlaybackRung = Schema.Struct({
  plan: TranscodePlan,
  bandwidthKbps: PositiveInt,
  averageBandwidthKbps: PositiveInt,
  width: Schema.optionalKey(PositiveInt),
  height: Schema.optionalKey(PositiveInt),
  frameRate: Schema.optionalKey(Schema.Finite),
  codecs: Schema.optionalKey(Schema.String),
}).annotate({ identifier: "PlaybackRung" });
export type PlaybackRung = typeof PlaybackRung.Type;

/** MPEG-TS packaging on top of the elementary streams (packet headers, PES, PAT/PMT, PCR). */
export const TS_OVERHEAD = 1.06;
/** A converted picture's peak rate against its target in VBR mode (`-maxrate`). */
export const VBR_MAXRATE_FACTOR = 1.5;
/** The rate-control buffer of a converted picture, in seconds of its target rate (`-bufsize`). */
export const VBV_BUFFER_SECONDS = 2;
/** The segment length the peak of a converted picture is judged over (the capture's ~6 s). */
const SEGMENT_SECONDS = 6;
/** How far above its target a constant-quality picture may peak: nothing caps it. */
const CQP_PEAK_FACTOR = 2.5;
/** A copied original's peak against its average when the segments have not shown it yet. */
const UNMEASURED_PEAK_FACTOR = 1.5;

/**
 * The highest bitrate one segment of a converted picture reaches against its target: the
 * encoder's peak rate plus what its buffer lets through within one segment.
 */
export const encodedPeakFactor = (mode: RateControl): number =>
  mode === "cqp"
    ? CQP_PEAK_FACTOR
    : (mode === "cbr" ? 1 : VBR_MAXRATE_FACTOR) + VBV_BUFFER_SECONDS / SEGMENT_SECONDS;

/** H.264 levels (Table A-1): macroblocks per second, per frame, and the Main bitrate in kbit/s. */
const h264Levels: ReadonlyArray<readonly [level: number, mbps: number, fs: number, kbps: number]> =
  [
    [10, 1485, 99, 64],
    [11, 3000, 396, 192],
    [12, 6000, 396, 384],
    [13, 11_880, 396, 768],
    [20, 11_880, 396, 2000],
    [21, 19_800, 792, 4000],
    [22, 20_250, 1620, 4000],
    [30, 40_500, 1620, 10_000],
    [31, 108_000, 3600, 14_000],
    [32, 216_000, 5120, 20_000],
    [40, 245_760, 8192, 20_000],
    [41, 245_760, 8192, 50_000],
    [42, 522_240, 8704, 50_000],
    [50, 589_824, 22_080, 135_000],
    [51, 983_040, 36_864, 240_000],
    [52, 2_073_600, 36_864, 240_000],
  ];

/** High profile allows 1.25 times the Main bitrate of a level. */
const HIGH_BITRATE_FACTOR = 1.25;

/**
 * The lowest H.264 level (×10: 31 is 3.1) whose limits a High-profile picture of this size,
 * frame rate and peak rate fits; the encoders are told to write it, and the playlist says it.
 */
export const h264Level = (input: {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly peakKbps: number;
}): number => {
  const frame = Math.ceil(input.width / 16) * Math.ceil(input.height / 16);
  const perSecond = frame * input.fps;
  const found = h264Levels.find(
    ([, mbps, fs, kbps]) =>
      frame <= fs && perSecond <= mbps && input.peakKbps <= kbps * HIGH_BITRATE_FACTOR,
  );
  return found?.[0] ?? 52;
};

/** A level as ffmpeg's encoders take it: 31 is "3.1". */
export const h264LevelName = (level: number): string => `${Math.floor(level / 10)}.${level % 10}`;

const hex2 = (value: number): string => value.toString(16).toUpperCase().padStart(2, "0");

/** H.264 profile_idc and constraint flags for the RFC 6381 `avc1.PPCCLL` string. */
const avcProfiles: Readonly<Record<string, string>> = {
  baseline: "42E0",
  main: "4D40",
  extended: "5800",
  high: "6400",
  high10: "6E00",
  high422: "7A00",
  high444predictive: "F400",
};

/** The level ffprobe reports for H.264 (40 for 4.0); some write it as "4" or "4.0". */
const avcLevel = (level: string | undefined): number | undefined => {
  if (level === undefined) return undefined;
  const value = Number(level);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return value < 10 ? Math.round(value * 10) : Math.round(value);
};

/** RFC 6381 for a copied picture, when its profile and level are known (H.264 and HEVC). */
const copiedVideoCodec = (video: VideoTrack): string | undefined => {
  const codec = normaliseCodec(video.codec);
  const profile = video.profile === undefined ? undefined : normaliseProfile(video.profile);
  if (codec === "h264") {
    const level = avcLevel(video.level);
    const flags = profile === undefined ? undefined : avcProfiles[profile];
    return flags === undefined || level === undefined ? undefined : `avc1.${flags}${hex2(level)}`;
  }
  if (codec === "hevc") {
    // ffprobe reports HEVC levels as 30 times the level (120 is 4.0), as the codec string wants.
    const level = Number(video.level);
    const kind = profile === "main" ? "1.6" : profile === "main10" ? "2.4" : undefined;
    return kind === undefined || !Number.isInteger(level) || level <= 0
      ? undefined
      : `hvc1.${kind}.L${level}.B0`;
  }
  return undefined;
};

/** RFC 6381 for an audio track as it reaches the player; undefined for one nobody names. */
const audioCodec = (track: AudioTrack): string | undefined => {
  switch (normaliseCodec(track.codec)) {
    case "aac": {
      const profile = track.profile?.toLowerCase().replace(/[\s_-]/gu, "");
      return profile === "heaacv2" ? "mp4a.40.29" : profile === "heaac" ? "mp4a.40.5" : "mp4a.40.2";
    }
    case "ac3":
      return "ac-3";
    case "eac3":
      return "ec-3";
    case "mp3":
      return "mp4a.40.34";
    default:
      return undefined;
  }
};

/** The audio tracks a rung carries, as they reach the player. */
const outputAudio = (audio: AudioPlan, tracks: ReadonlyArray<AudioTrack>): AudioTrack[] => {
  switch (audio._tag) {
    case "None":
      return [];
    case "Copy":
      return [...tracks];
    case "CopyTrack": {
      const track = tracks[audio.trackIndex];
      return track === undefined ? [] : [track];
    }
    case "Encode":
      return [
        {
          codec: "aac",
          profile: "LC",
          channels: audio.channels,
          bitrateKbps: audio.bitrateKbps,
        },
      ];
  }
};

/** Every codec of a rung in RFC 6381, picture first; undefined unless every one is known. */
const rungCodecs = (
  video: VideoPlan,
  audio: ReadonlyArray<AudioTrack>,
  stream: StreamInfo,
  level: number | undefined,
): string | undefined => {
  const picture =
    video._tag === "Encode"
      ? [`avc1.6400${hex2(level ?? 40)}`]
      : video._tag === "Copy" && stream.video !== undefined
        ? [copiedVideoCodec(stream.video)]
        : [];
  const codecs = [...picture, ...new Set(audio.map(audioCodec))];
  if (codecs.length === 0 || codecs.some((codec) => codec === undefined)) return undefined;
  return codecs.join(",");
};

/**
 * What a plan's playlist entry says: honest peak and average bandwidth (a converted picture from
 * its encoder's caps; a copied one from the segments' measured rate, else the probe), picture
 * size, frame rate and codecs.
 */
export const rungOf = (
  plan: TranscodePlan,
  stream: StreamInfo,
  rate: SourceRate | undefined,
): PlaybackRung => {
  const audio = outputAudio(plan.audio, stream.audio);
  const audioKbps = audioTracksKbps(audio);
  let averageKbps: number;
  let peakKbps: number;
  let picture: { width: number; height: number; frameRate: number } | undefined;
  let level: number | undefined;
  if (plan.video._tag === "Encode") {
    const video = plan.video;
    const videoPeak = video.bitrateKbps * encodedPeakFactor(video.rateControl);
    averageKbps = (video.bitrateKbps + audioKbps) * TS_OVERHEAD;
    peakKbps = (videoPeak + audioKbps) * TS_OVERHEAD;
    picture = { width: video.width, height: video.height, frameRate: video.fps };
    level = h264Level({ ...video, peakKbps: videoPeak });
  } else {
    // The original's bytes, with the sound swapped for what the rung carries.
    const original = sourceKbpsOf(stream, rate);
    const originalPeak = rate?.peakKbps ?? original * UNMEASURED_PEAK_FACTOR;
    const sourceAudio = audioTracksKbps(stream.audio);
    const swap = (kbps: number) => Math.max(audioKbps, kbps - sourceAudio + audioKbps);
    averageKbps = swap(original);
    peakKbps = Math.max(averageKbps, swap(originalPeak));
    picture =
      plan.video._tag === "Copy" && stream.video !== undefined
        ? {
            width: stream.video.width,
            height: stream.video.height,
            frameRate: stream.video.fps,
          }
        : undefined;
  }
  const codecs = rungCodecs(plan.video, audio, stream, level);
  return {
    plan,
    bandwidthKbps: Math.max(1, Math.ceil(peakKbps)),
    averageBandwidthKbps: Math.max(1, Math.ceil(averageKbps)),
    ...(picture === undefined
      ? {}
      : { width: picture.width, height: picture.height, frameRate: picture.frameRate }),
    ...(codecs === undefined ? {} : { codecs }),
  };
};

/** What decides a rung's bytes: two plans with the same tracks are the same rung. */
const tracksKey = (plan: TranscodePlan): string => JSON.stringify([plan.video, plan.audio]);

/** Whether a plan sends the original picture in a codec other than H.264. */
const copiesOtherCodec = (plan: TranscodePlan, stream: StreamInfo): boolean =>
  plan.video._tag === "Copy" &&
  stream.video !== undefined &&
  normaliseCodec(stream.video.codec) !== "h264";

/** The ladder's levels for "Auto" on `network`: the network default and every one below. */
const autoLevels = (context: TranscodeContext): ReadonlyArray<QualityLevel> => {
  const top = context.network === undefined ? "original" : autoQualityByNetwork[context.network];
  const levels = qualityLadder.map((rung) => rung.level);
  return levels.slice(levels.indexOf(top));
};

/**
 * The session's ladder, best first; never empty. "Auto" offers the network default and every
 * rung below it that needs less bandwidth (see the module comment); a fixed quality or the
 * original is one rung. `rate` is the original's measured bitrate (`SourceRate`).
 */
export const decideLadder = (context: TranscodeContext): ReadonlyArray<PlaybackRung> => {
  const { stream } = context;
  const rate = context.sourceRate;
  if (context.quality._tag !== "Auto") {
    return [rungOf(decideTranscode(context), stream, rate)];
  }
  const reason = context.network === "mobile" ? "mobileData" : "bandwidth";
  const plans = autoLevels(context).map((level, index) =>
    // Below the default every rung is there for the bandwidth.
    planForTarget(context, qualityTarget(level, index === 0 ? reason : "bandwidth")),
  );
  const [top] = plans;
  if (top === undefined) return [];
  if (copiesOtherCodec(top, stream)) return [rungOf(top, stream, rate)];
  const rungs: PlaybackRung[] = [];
  const seen = new Set<string>();
  for (const plan of plans) {
    const key = tracksKey(plan);
    if (seen.has(key)) continue;
    seen.add(key);
    const rung = rungOf(plan, stream, rate);
    const above = rungs.at(-1);
    // Players order variants by their peak: a rung must be below the one above in both.
    if (
      above !== undefined &&
      (rung.bandwidthKbps >= above.bandwidthKbps ||
        rung.averageBandwidthKbps >= above.averageBandwidthKbps)
    ) {
      continue;
    }
    rungs.push(rung);
  }
  return rungs;
};

/**
 * The rung a player is playing, by the bandwidth its selected variant declares (hls.js'
 * `level.maxBitrate`, Media3's `Format.bitrate`, in bit/s); the closest one, since each rung's
 * bandwidth is unique.
 */
export const rungPlaying = (
  rungs: ReadonlyArray<PlaybackRung> | undefined,
  bitsPerSecond: number | undefined,
): PlaybackRung | undefined => {
  if (rungs === undefined || rungs.length === 0) return undefined;
  if (rungs.length === 1) return rungs[0];
  if (bitsPerSecond === undefined || !Number.isFinite(bitsPerSecond)) return undefined;
  const kbps = bitsPerSecond / 1000;
  return rungs.reduce((best, rung) =>
    Math.abs(rung.bandwidthKbps - kbps) < Math.abs(best.bandwidthKbps - kbps) ? rung : best,
  );
};

/** The plan a session starts on: its first rung's. */
export const startPlan = (rungs: ReadonlyArray<PlaybackRung> | undefined) => rungs?.[0]?.plan;
