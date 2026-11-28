/**
 * Where a segment's bytes are: its own file in the cache, or a slice of a finished recording's
 * file once the cache let it go. ffmpeg reads a slice through its `subfile` protocol, which also
 * works inside `concat:` (`subfile,,start,<offset>,end,<offset + bytes>,,:<file>`).
 */
import { isAbsolute, relative, resolve } from "node:path";

/** A byte range of a file. */
export interface FileSlice {
  readonly offset: number;
  readonly bytes: number;
}

/** A segment's bytes: a whole file, or a slice of one. */
export interface SegmentBytes {
  /** The file on disk. */
  readonly file: string;
  /** The part of `file` that is the segment; absent when the file is the segment. */
  readonly slice?: FileSlice | undefined;
}

/** What ffmpeg opens for a segment's bytes. */
export const ffmpegInput = (bytes: SegmentBytes): string =>
  bytes.slice === undefined
    ? bytes.file
    : `subfile,,start,${bytes.slice.offset},end,${bytes.slice.offset + bytes.slice.bytes},,:${bytes.file}`;

/** The file behind an ffmpeg input made by {@link ffmpegInput}. */
export const inputFile = (input: string): string => {
  if (!input.startsWith("subfile,,")) return input;
  const marker = input.indexOf(",,:", "subfile,,".length);
  return marker === -1 ? input : input.slice(marker + ",,:".length);
};

/** `path` under `directory`, or `undefined` when it would leave it. */
export const inside = (directory: string, path: string): string | undefined => {
  const file = resolve(directory, path);
  const rest = relative(resolve(directory), file);
  return rest.startsWith("..") || isAbsolute(rest) ? undefined : file;
};
