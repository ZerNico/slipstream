import type { SimilarPreview } from "@slipstream/api";
import type { Collection, RecordingId } from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import { useMoveSimilar } from "~/api/mutations.ts";
import { Dialog } from "~/ui/dialog.tsx";
import { Button } from "~/ui/primitives/button.tsx";
import { toast } from "~/ui/toast-manager.ts";

/**
 * "Move 4 similar recordings to “Formel 1” too?" (recording model, "also move similar ones"):
 * asked after a recording was moved into a collection by hand, when the server's preview found
 * others like it. *Move* widens the collection's conditions; *Not now* leaves it as it is.
 */
export function SimilarPrompt({
  collection,
  recordingId,
  preview,
  onClose,
}: {
  collection: Collection;
  recordingId: RecordingId;
  preview: SimilarPreview;
  onClose: () => void;
}) {
  const move = useMoveSimilar();
  const items = [...preview.past, ...preview.future];
  const count = items.length;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      label={m.similar_title({ count, name: collection.name })}
      showTitle
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {m.similar_not_now()}
          </Button>
          <Button
            variant="primary"
            busy={move.isPending}
            onClick={() =>
              move.mutate(
                { collectionId: collection.id, recordingId },
                {
                  onSuccess: () => {
                    toast({ title: m.similar_moved({ count, name: collection.name }) });
                    onClose();
                  },
                  onError: () => {
                    toast({ title: m.library_action_failed(), type: "error" });
                    onClose();
                  },
                },
              )
            }
          >
            {m.similar_move()}
          </Button>
        </>
      }
    >
      <p className="p-5.5 text-[14px] text-fg-2">
        {m.similar_names({ titles: items.map((item) => item.title) })}
      </p>
    </Dialog>
  );
}
