import { markedBy, type WatchedMark, watchedMarks } from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import { useMarkRecordings } from "~/api/mutations.ts";
import { Icon } from "~/ui/icon.tsx";
import { CheckIcon, UndoIcon } from "~/ui/icons.ts";
import { MenuItem } from "~/ui/menu.tsx";
import { Button } from "~/ui/primitives/button.tsx";
import { toast } from "~/ui/toast-manager.ts";
import type { Entry } from "./library.ts";

const markIcon = { watched: CheckIcon, unwatched: UndoIcon } as const;

const oneLabel = { watched: m.library_mark_watched, unwatched: m.library_mark_unwatched } as const;
const oneToast = {
  watched: m.library_marked_watched,
  unwatched: m.library_marked_unwatched,
} as const;
const allLabel = {
  watched: m.library_mark_all_watched,
  unwatched: m.library_mark_all_unwatched,
} as const;
const allToast = {
  watched: m.library_marked_all_watched,
  unwatched: m.library_marked_all_unwatched,
} as const;

/** Marks the entries `mark` changes, with a toast for one or for all. */
const useMark = (toasts: Readonly<Record<WatchedMark, () => string>>) => {
  const marking = useMarkRecordings();
  const mark = (entries: readonly Entry[], next: WatchedMark) =>
    marking.mutate(
      { recordingIds: markedBy(entries, next).map((entry) => entry.id), mark: next },
      {
        onSuccess: () => toast({ title: toasts[next]() }),
        onError: () => toast({ title: m.library_action_failed(), type: "error" }),
      },
    );
  return { mark, busy: marking.isPending };
};

/** "Mark as watched" / "Mark as unwatched" in a recording's ⋯ menu, whichever apply. */
export function WatchedMenuItems({ entry }: { entry: Entry }) {
  const { mark } = useMark(oneToast);
  return watchedMarks([entry]).map((next) => (
    <MenuItem
      key={next}
      icon={<Icon icon={markIcon[next]} size={16} />}
      onSelect={() => mark([entry], next)}
    >
      {oneLabel[next]()}
    </MenuItem>
  ));
}

/** "Mark all as watched" / "Mark all as unwatched" on a group page, whichever apply. */
export function MarkAllButtons({ entries }: { entries: readonly Entry[] }) {
  const { mark, busy } = useMark(allToast);
  return watchedMarks(entries).map((next) => (
    <Button
      key={next}
      icon={<Icon icon={markIcon[next]} size={16} />}
      busy={busy}
      onClick={() => mark(entries, next)}
    >
      {allLabel[next]()}
    </Button>
  ));
}
