/**
 * Shared test helpers: temp directories and settings that point the server at them.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import type { ServerSettings } from "../src/config.ts";

/** A fresh temp directory, removed when the surrounding scope closes. */
export const tempDir = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "slipstream-server-"))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);

/** Settings for a server whose state lives under `root`. */
export const testSettings = (
  root: string,
  overrides: Partial<ServerSettings> = {},
): ServerSettings => ({
  host: "127.0.0.1",
  port: 0,
  configDir: join(root, "config"),
  cacheDir: join(root, "cache"),
  recordingsDir: join(root, "recordings"),
  publicUrl: undefined,
  trustedProxies: [],
  webDir: undefined,
  timeZone: "Europe/Berlin",
  sourceCheckIntervalMillis: 3_600_000,
  ffmpegPath: "ffmpeg",
  ffprobePath: "ffprobe",
  freeSpaceFloorBytes: 0,
  advertise: false,
  startupChecks: false,
  // Short segments and grace so captures and stops settle within a test's patience.
  recorder: { segmentSeconds: 2, endGraceMs: 3000 },
  ...overrides,
});

/** The media playlist URIs a multivariant playlist lists, in order. */
export const rungUris = (master: string): string[] =>
  master.split("\n").filter((line) => line !== "" && !line.startsWith("#"));

/**
 * Fetches a playlist as a player does: a session's multivariant playlist is followed to its
 * first rung's media playlist (where players start). `url` is the playlist fetched last.
 */
export const fetchMedia = async (playlistUrl: string | URL, base: string) => {
  let url = new URL(playlistUrl, base);
  let response = await fetch(url);
  let body = await response.text();
  const first = rungUris(body)[0];
  if (response.status === 200 && body.includes("#EXT-X-STREAM-INF") && first !== undefined) {
    url = new URL(first, url);
    response = await fetch(url);
    body = await response.text();
  }
  return { url, status: response.status, type: response.headers.get("content-type"), body };
};
