import { isPlayable, type Recording } from "./recording.ts";

/*
 * Mark as watched / Mark as unwatched, as Plex has them, for web and app. Watched leaves
 * Continue watching; unwatched also clears the resume position, so it is "New" again. Only a
 * recording holding something to watch (`isPlayable`) can be marked.
 */

/** Which way a recording is marked. */
export type WatchedMark = "watched" | "unwatched";

/** What marking reads from a recording as the API lists it. */
export interface MarkableRecording {
  readonly state: Recording["state"];
  /** Whether the viewer finished it. */
  readonly watched: boolean;
  /** The viewer's resume position from the recorded start. */
  readonly positionMillis: number;
}

/** Whether `mark` changes `recording`: watched when it is not, unwatched when watched or started. */
export const marksChange = (recording: MarkableRecording, mark: WatchedMark): boolean =>
  isPlayable(recording) &&
  (mark === "watched" ? !recording.watched : recording.watched || recording.positionMillis > 0);

/**
 * The marks to offer for recordings, in menu order: one recording or a whole group. "Mark as
 * watched" while one of them is not watched; "Mark as unwatched" while one is watched or
 * started; both for a started one, or a group of both kinds; none when nothing can be marked.
 */
export const watchedMarks = (recordings: readonly MarkableRecording[]): readonly WatchedMark[] =>
  (["watched", "unwatched"] as const).filter((mark) =>
    recordings.some((recording) => marksChange(recording, mark)),
  );

/** The recordings `mark` changes, the ones a group's "Mark all" sends. */
export const markedBy = <R extends MarkableRecording>(
  recordings: readonly R[],
  mark: WatchedMark,
): readonly R[] => recordings.filter((recording) => marksChange(recording, mark));

/** The playback state a mark stores: watched or not, from the start either way. */
export const markedProgress = (
  mark: WatchedMark,
): { readonly positionMillis: number; readonly watched: boolean } => ({
  positionMillis: 0,
  watched: mark === "watched",
});
