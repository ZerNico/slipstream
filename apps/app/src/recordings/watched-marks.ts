import type { RecordingEntry } from "@slipstream/api";
import { markedBy, type RecordingId, type WatchedMark, watchedMarks } from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import type { IconName } from "../ui/Icon.tsx";

/** One "Mark as watched" / "Mark as unwatched" row, for one recording or a whole group. */
export interface MarkRow {
  readonly mark: WatchedMark;
  readonly icon: IconName;
  readonly title: string;
  /** What the toast says once it is done. */
  readonly done: string;
  /** The recordings it changes. */
  readonly recordingIds: readonly RecordingId[];
}

/**
 * The marks to offer (`watchedMarks` in the domain), worded for one recording or, with `all`,
 * for a group ("Mark all as watched").
 */
export const markRows = (entries: readonly RecordingEntry[], all: boolean): readonly MarkRow[] =>
  watchedMarks(entries).map((mark) => {
    const recordingIds = markedBy(entries, mark).map((entry) => entry.id);
    if (mark === "watched") {
      return {
        mark,
        icon: "check",
        title: all ? m.library_mark_all_watched() : m.library_mark_watched(),
        done: all ? m.library_marked_all_watched() : m.library_marked_watched(),
        recordingIds,
      };
    }
    return {
      mark,
      icon: "start",
      title: all ? m.library_mark_all_unwatched() : m.library_mark_unwatched(),
      done: all ? m.library_marked_all_unwatched() : m.library_marked_unwatched(),
      recordingIds,
    };
  });
