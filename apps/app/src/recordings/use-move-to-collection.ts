import type { RecordingEntry } from "@slipstream/api";
import type { Collection } from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import { useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Alert } from "react-native";
import { queryKeys } from "../api/keys.ts";
import { apiActions } from "../api/queries.ts";
import { useSession } from "../session/session-context.ts";
import { useToast } from "../ui/toast.ts";
import { mayAskSimilar, similarQuestion } from "./move-to-collection.ts";

/**
 * Moves a recording into a collection by hand (`null`: back to where the matchers put it), as
 * the web's Move menu does. After a move into a collection, someone who may edit collections is
 * asked, as the phone asks everything, whether similar recordings should follow: the server's
 * preview says which, and none means no question.
 */
export const useMoveToCollection = (entry: RecordingEntry) => {
  const queryClient = useQueryClient();
  const { account, runAction } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.recordingsAll }),
      queryClient.invalidateQueries({ queryKey: queryKeys.collections }),
    ]);
  const failed = () => toast({ text: m.library_action_failed() });

  const moveSimilar = (collection: Collection, count: number) =>
    runAction(apiActions.moveSimilar(collection.id, entry.id))
      .then(refresh)
      .then(() => {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        toast({ text: m.similar_moved({ count, name: collection.name }) });
      })
      .catch(failed);

  /** The question after a move, or the plain "Moved to" when there is nothing to ask. */
  const askSimilar = async (collection: Collection) => {
    const preview = mayAskSimilar(account?.role === "admin", collection)
      ? await runAction(apiActions.previewSimilar(collection.id, entry.id)).catch(() => undefined)
      : undefined;
    const question = preview === undefined ? undefined : similarQuestion(preview, collection);
    if (question === undefined) {
      toast({ text: m.move_done({ name: collection.name }) });
      return;
    }
    Alert.alert(question.title, question.message, [
      { text: m.similar_not_now(), style: "cancel" },
      { text: m.similar_move(), onPress: () => void moveSimilar(collection, question.count) },
    ]);
  };

  return {
    busy,
    moveTo: (collection: Collection | null) => {
      if (busy) return;
      setBusy(true);
      runAction(
        apiActions.updateRecording(entry.id, { pinnedCollectionId: collection?.id ?? null }),
      )
        .then(refresh)
        .then(() =>
          collection === null
            ? toast({ text: m.move_done({ name: m.move_no_collection() }) })
            : askSimilar(collection),
        )
        .catch(failed)
        .finally(() => setBusy(false));
    },
  };
};
