import { describe, expect, it } from "vitest";
import type { RecordingState } from "../src/recording.ts";
import {
  markedBy,
  markedProgress,
  marksChange,
  type MarkableRecording,
  watchedMarks,
} from "../src/watched-mark.ts";

const recording = (
  state: RecordingState,
  watched = false,
  positionMillis = 0,
): MarkableRecording => ({ state, watched, positionMillis });

describe("watchedMarks", () => {
  it("offers Mark as watched for an unwatched recording", () => {
    expect(watchedMarks([recording("completed")])).toEqual(["watched"]);
  });

  it("offers Mark as unwatched for a watched recording", () => {
    expect(watchedMarks([recording("completed", true)])).toEqual(["unwatched"]);
  });

  it("offers both for a started one", () => {
    expect(watchedMarks([recording("incomplete", false, 60_000)])).toEqual([
      "watched",
      "unwatched",
    ]);
  });

  it("marks a running recording, which plays already", () => {
    expect(watchedMarks([recording("recording")])).toEqual(["watched"]);
  });

  it("offers nothing for a recording with nothing to watch", () => {
    for (const state of ["scheduled", "failed", "cancelled"] as const) {
      expect(watchedMarks([recording(state, true, 5)])).toEqual([]);
    }
  });

  it("offers what any recording of a group needs", () => {
    expect(watchedMarks([recording("completed", true), recording("completed")])).toEqual([
      "watched",
      "unwatched",
    ]);
    expect(watchedMarks([recording("completed", true), recording("scheduled")])).toEqual([
      "unwatched",
    ]);
    expect(watchedMarks([])).toEqual([]);
  });
});

describe("markedBy", () => {
  it("picks the recordings a mark changes", () => {
    const fresh = recording("completed");
    const seen = recording("completed", true);
    const started = recording("completed", false, 1);
    const later = recording("scheduled");
    const all = [fresh, seen, started, later];
    expect(markedBy(all, "watched")).toEqual([fresh, started]);
    expect(markedBy(all, "unwatched")).toEqual([seen, started]);
    expect(marksChange(later, "watched")).toBe(false);
  });
});

describe("markedProgress", () => {
  it("starts from the beginning either way", () => {
    expect(markedProgress("watched")).toEqual({ positionMillis: 0, watched: true });
    expect(markedProgress("unwatched")).toEqual({ positionMillis: 0, watched: false });
  });
});
