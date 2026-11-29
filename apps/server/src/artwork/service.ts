/**
 * Artwork (SPEC 7.4): a stored recording's picture from the one resolver (`resolveArtwork` in
 * the domain) with the household's artwork order, and the bytes of grabbed frames.
 */
import { existsSync, readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { NotFound } from "@slipstream/api";
import { type ArtworkOrder, resolveArtwork, type User } from "@slipstream/domain";
import { ServerConfig } from "../config.ts";
import { Db } from "../db/client.ts";
import { toInstant } from "../db/codec.ts";
import { recordings } from "../db/schema.ts";
import { loadViewer, type Viewer, visibleRecordings } from "../household/viewer.ts";
import { loadRecordings, type StoredRecording } from "../recordings/store.ts";
import { framePath } from "./frames.ts";

/** The artwork of a stored recording: its guide image, its frame, else generated. */
export const recordingArtwork = (stored: StoredRecording, order: ArtworkOrder) =>
  resolveArtwork(
    {
      channelId: stored.recording.channelId,
      title: stored.recording.title,
      categories: stored.recording.categories,
      imageUrl: stored.recording.imageUrl,
      onlineImageUrl: stored.recording.onlineImageUrl,
      frame:
        stored.frameAt === undefined
          ? undefined
          : { recordingId: stored.recording.id, grabbedAt: toInstant(stored.frameAt) },
    },
    order,
  );

const makeArtwork = Effect.gen(function* () {
  const { read } = yield* Db;
  const config = yield* ServerConfig;

  /** The stored recordings among `list` the viewer may see. */
  const visible = (viewer: Viewer, list: ReadonlyArray<StoredRecording>) =>
    visibleRecordings(read, viewer, list, config.timeZone);

  /** The JPEG of a recording's frame. */
  const frame = (actor: User, recordingId: string) =>
    Effect.gen(function* () {
      const viewer = yield* loadViewer(read, actor);
      const [stored] = yield* visible(
        viewer,
        yield* loadRecordings(read, eq(recordings.id, recordingId)),
      );
      if (stored === undefined)
        return yield* new NotFound({ entity: "recording", id: recordingId });
      const file = framePath(config.cacheDir, stored.recording.id);
      if (stored.frameAt === undefined || !existsSync(file)) {
        return yield* new NotFound({ entity: "frame", id: recordingId });
      }
      return new Uint8Array(readFileSync(file));
    });

  return { frame };
});

/** Frame bytes. */
export class Artwork extends Context.Service<Artwork, Effect.Success<typeof makeArtwork>>()(
  "@slipstream/server/Artwork",
) {
  static readonly layer = Layer.effect(Artwork, makeArtwork);
}
