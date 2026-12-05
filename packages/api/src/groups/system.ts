import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";
import {
  CaptureId,
  CaptureState,
  ChannelId,
  HardwareCaps,
  Instant,
  RecordingId,
  RecordingState,
  SourceHealth,
  SourceId,
  UserId,
} from "@slipstream/domain";
import { Authentication } from "../security.ts";

/**
 * What a storage location holds: the cache (live TV buffers, recordings while they run) or the
 * finished recordings' files.
 */
export const StorageRole = Schema.Literals(["cache", "recordings"]);
export type StorageRole = typeof StorageRole.Type;

/** One storage location and how it is used. */
export const StorageUsage = Schema.Struct({
  role: StorageRole,
  path: Schema.String,
  totalBytes: Schema.Int,
  freeBytes: Schema.Int,
  recordingsBytes: Schema.Int,
  /** Pause-and-rewind (DVR window) data. */
  bufferBytes: Schema.Int,
  /** Below this, DVR windows shrink first, then old unprotected recordings go. */
  freeSpaceFloorBytes: Schema.Int,
}).annotate({ identifier: "StorageUsage" });
export type StorageUsage = typeof StorageUsage.Type;

/** The location with `role`. */
export const storageWith = (
  storage: ReadonlyArray<StorageUsage>,
  role: StorageRole,
): StorageUsage | undefined => storage.find((entry) => entry.role === role);

/** The system page: versions, the ffmpeg self-check, storage and source health. */
export const SystemInfo = Schema.Struct({
  version: Schema.String,
  /** The household's IANA time zone ("Europe/Berlin"): rule weekdays and group paths use it. */
  timeZone: Schema.String,
  ffmpeg: Schema.Struct({
    version: Schema.String,
    selfCheck: Schema.Literals(["ok", "failed", "pending"]),
    detail: Schema.optionalKey(Schema.String),
  }),
  /** Hardware encoders the startup test found; absent until detection has run. */
  hardware: Schema.optionalKey(HardwareCaps),
  storage: Schema.Array(StorageUsage),
  sources: Schema.Array(Schema.Struct({ sourceId: SourceId, health: SourceHealth })),
}).annotate({ identifier: "SystemInfo" });
export type SystemInfo = typeof SystemInfo.Type;

/**
 * Live state changes pushed over SSE so badges and progress update without a reload.
 * `Connected` is sent once, immediately after the stream opens (and after every reconnect), so
 * clients know it is live and can refetch what they may have missed while disconnected.
 */
export const ServerEvent = Schema.TaggedUnion({
  Connected: { at: Instant },
  RecordingChanged: { recordingId: RecordingId, state: RecordingState },
  /**
   * A recording was deleted (by someone, or by retention or the disk guard). `ownerIds` are its
   * owners at the moment it went, so the server can still tell who may hear about it once the
   * row is gone, and clients drop it from lists and close a player showing it.
   */
  RecordingRemoved: { recordingId: RecordingId, ownerIds: Schema.NonEmptyArray(UserId) },
  /**
   * A good repeat replaced a damaged recording (§3.7): `id` is the repeat, `replacedId` the
   * original, now hidden. Lists drop the original; the TV shows a toast when it is open.
   */
  RecordingReplaced: { id: RecordingId, replacedId: RecordingId },
  CaptureChanged: { captureId: CaptureId, channelId: ChannelId, state: CaptureState },
  SourceHealthChanged: { sourceId: SourceId, health: SourceHealth },
  GuideRefreshed: { sourceId: SourceId },
}).annotate({ identifier: "ServerEvent" });
export type ServerEvent = typeof ServerEvent.Type;

/** The public health probe's answer. */
export const HealthStatus = Schema.Struct({ status: Schema.Literal("ok") }).annotate({
  identifier: "HealthStatus",
});
export type HealthStatus = typeof HealthStatus.Type;

/**
 * The oldest client version this server's API still serves. Clients (the Android app today) are
 * released together with the server under one version; bump this to the release that introduces
 * a change older clients cannot handle (a field they require is gone, an answer changed shape).
 * Additive changes leave it alone.
 */
export const MINIMUM_CLIENT_VERSION = "0.1.12";

/**
 * One way to get a client of a release: for which `platform` (`android`) in which `format`
 * (`apk`), from where, and the checksums file listing its SHA-256 (`sha256sum` format) when the
 * client may install it itself. Platforms and formats are open strings, so a client reads lists
 * naming ones it does not know yet and picks the entry it can use.
 */
export const ClientDownload = Schema.Struct({
  platform: Schema.String,
  format: Schema.String,
  url: Schema.String,
  checksumsUrl: Schema.optionalKey(Schema.String),
}).annotate({ identifier: "ClientDownload" });
export type ClientDownload = typeof ClientDownload.Type;

/**
 * The client release that goes with this server: the server's version (the one its clients
 * should run), the oldest client version it still serves (`MINIMUM_CLIENT_VERSION`; older ones
 * must update first) and where to download the release for each platform it is built for. A
 * client older than `version` may update; one older than `minimumVersion` has to. Clients
 * installed from a store update there and only read the versions.
 *
 * Deliberately stable: a client of any version must read it, also one too old or too new for
 * the rest of the API. Fields are only ever added; readers ignore the ones they do not know.
 */
export const ClientRelease = Schema.Struct({
  /** The server's version, which is also its clients' (`0.1.13`). */
  version: Schema.String,
  /** The oldest client version the API still serves. */
  minimumVersion: Schema.String,
  /** The release's downloads, one per platform and format. */
  downloads: Schema.Array(ClientDownload),
}).annotate({ identifier: "ClientRelease" });
export type ClientRelease = typeof ClientRelease.Type;

/** System: health probe and client release (public), system info and the live event stream. */
export class SystemGroup extends HttpApiGroup.make("system")
  .add(
    HttpApiEndpoint.get("health", "/health", {
      success: HealthStatus,
    }),
    HttpApiEndpoint.get("clientRelease", "/clients/release", { success: ClientRelease }),
    HttpApiEndpoint.get("info", "/system", { success: SystemInfo }).middleware(Authentication),
    HttpApiEndpoint.get("events", "/events", {
      success: HttpApiSchema.StreamSse({ data: ServerEvent, keepAlive: "30 seconds" }),
    }).middleware(Authentication),
  )
  .annotateMerge(OpenApi.annotations({ title: "System" })) {}
