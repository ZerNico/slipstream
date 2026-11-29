import { DateTime, Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";
import { type Instant, RecordingId } from "@slipstream/domain";
import { NotFound } from "../errors.ts";
import { Authentication } from "../security.ts";

/** Media type of grabbed frames. */
export const frameContentType = "image/jpeg";

/**
 * Where a recording's frame is served. `v` is the frame's moment in epoch milliseconds, so the
 * URL changes when a frame is grabbed again and the response can be cached as immutable.
 */
export const frameUrl = (recordingId: RecordingId, grabbedAt: Instant): string =>
  `/api/artwork/frames/${encodeURIComponent(recordingId)}?v=${DateTime.toEpochMillis(grabbedAt)}`;

/**
 * Artwork (SPEC 7.4): entries carry their picture already (`RecordingEntry.artwork`, resolved
 * by `resolveArtwork` in the domain with the household's artwork order); a grabbed frame is
 * served here.
 *
 * - `frame`: the JPEG bytes (`Cache-Control: private, max-age=31536000, immutable`), from the
 *   session cookie or bearer token like every other endpoint. `NotFound` with entity `frame`
 *   until one was grabbed, entity `recording` when the caller cannot see the recording.
 */
export class ArtworkGroup extends HttpApiGroup.make("artwork")
  .add(
    HttpApiEndpoint.get("frame", "/frames/:recordingId", {
      params: { recordingId: RecordingId },
      query: { v: Schema.optionalKey(Schema.String) },
      success: Schema.Uint8Array.pipe(
        HttpApiSchema.asUint8Array({ contentType: frameContentType }),
      ),
      error: NotFound,
    }),
  )
  .middleware(Authentication)
  .prefix("/artwork")
  .annotateMerge(OpenApi.annotations({ title: "Artwork" })) {}
