/**
 * The multivariant ("master") playlist of a playback session: one `EXT-X-STREAM-INF` per rung
 * of its ladder (`decideLadder` in the domain), best first, so players start on the first (the
 * network default) and adapt by themselves. Attributes follow Apple's HLS authoring spec:
 * BANDWIDTH (peak) and AVERAGE-BANDWIDTH in bit/s, CODECS (RFC 6381, only when every codec is
 * known), RESOLUTION and FRAME-RATE. Pure.
 *
 * Every rung's media playlist is generated from the same segment list as every other (only the
 * segment links differ), so segment boundaries, media sequence numbers, discontinuities,
 * program date times and windows match across rungs and a player can switch at any segment.
 */
import type { PlaybackRung } from "@slipstream/domain";

/** One line of the multivariant playlist: a rung and its media playlist's URI. */
export interface MasterEntry {
  readonly rung: Omit<PlaybackRung, "plan">;
  readonly uri: string;
}

/** The `EXT-X-STREAM-INF` attributes of a rung. */
export const streamInf = (rung: MasterEntry["rung"]): string =>
  [
    `BANDWIDTH=${rung.bandwidthKbps * 1000}`,
    `AVERAGE-BANDWIDTH=${rung.averageBandwidthKbps * 1000}`,
    ...(rung.codecs === undefined ? [] : [`CODECS="${rung.codecs}"`]),
    ...(rung.width === undefined || rung.height === undefined
      ? []
      : [`RESOLUTION=${rung.width}x${rung.height}`]),
    ...(rung.frameRate === undefined ? [] : [`FRAME-RATE=${rung.frameRate.toFixed(3)}`]),
  ].join(",");

/** The multivariant playlist listing `entries` in order. */
export const masterPlaylist = (entries: ReadonlyArray<MasterEntry>): string =>
  [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    ...entries.flatMap((entry) => [`#EXT-X-STREAM-INF:${streamInf(entry.rung)}`, entry.uri]),
    "",
  ].join("\n");
