import type { RecordingEntry } from "@slipstream/api";
import { m } from "@slipstream/i18n";
import { useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { queryKeys } from "../api/keys.ts";
import { apiActions } from "../api/queries.ts";
import { useSession } from "../session/session-context.ts";
import { useToast } from "../ui/toast.ts";
import { type MarkRow, markRows } from "./watched-marks.ts";

/**
 * Mark as watched / unwatched for one recording, or with `all` for every recording of a
 * group: the rows to offer and what pressing one does. The library and Continue watching
 * follow; a toast says it is done.
 */
export const useMarkWatched = (entries: readonly RecordingEntry[], all: boolean) => {
  const queryClient = useQueryClient();
  const { runAction } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return {
    busy,
    rows: markRows(entries, all),
    mark: (row: MarkRow) => {
      if (busy) return;
      setBusy(true);
      void Haptics.selectionAsync();
      runAction(apiActions.markRecordings(row.recordingIds, row.mark === "watched"))
        .then(() =>
          Promise.all([
            queryClient.invalidateQueries({ queryKey: queryKeys.recordingsAll }),
            queryClient.invalidateQueries({ queryKey: queryKeys.continueWatching }),
          ]),
        )
        .then(() => toast({ text: row.done }))
        .catch(() => toast({ text: m.library_action_failed() }))
        .finally(() => setBusy(false));
    },
  };
};
