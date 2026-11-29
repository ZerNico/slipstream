import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { SimilarPreview } from "@slipstream/api";
import type { Collection } from "@slipstream/domain";
import { useQueries } from "~/api/hooks.ts";
import { useUpdateRecording } from "~/api/mutations.ts";
import { m, pathLabels } from "@slipstream/i18n";
import { Icon } from "~/ui/icon.tsx";
import { AddIcon, FolderIcon } from "~/ui/icons.ts";
import { MenuItem, MenuLabel, MenuSeparator, ResponsiveMenu } from "~/ui/menu.tsx";
import { Button } from "~/ui/primitives/button.tsx";
import { toast } from "~/ui/toast-manager.ts";
import { groupKeyOf } from "./groups.ts";
import type { Entry } from "./library.ts";
import type { LibraryData } from "./queries.ts";
import { SimilarPrompt } from "./similar-prompt.tsx";

/**
 * "Move…" / "Add to collection…" (SPEC §7.5): pin the recording to a collection, unpin it, or
 * start a new collection from its group. A menu on desktop, a sheet on touch phones. After a
 * move into a collection, someone who may edit collections is asked whether similar recordings
 * should follow (the server's preview decides which; none means no question).
 */
export function CollectionMenu({ entry, data }: { entry: Entry; data: LibraryData }) {
  const update = useUpdateRecording();
  const client = useQueryClient();
  const queries = useQueries();
  const [similar, setSimilar] = useState<
    { readonly collection: Collection; readonly preview: SimilarPreview } | undefined
  >(undefined);
  const inCollection = entry.group.collectionId !== undefined;
  /** The preview of "also move similar ones", when it is worth asking; never fails the move. */
  const similarFor = async (collection: Collection) => {
    // A linked collection's conditions are its series recording's: the server refuses widening.
    if (!data.isAdmin || collection.follows !== undefined) return undefined;
    const preview = await client
      .fetchQuery(queries.similarPreview(collection.id, entry.id))
      .catch(() => undefined);
    return preview !== undefined && preview.past.length + preview.future.length > 0
      ? preview
      : undefined;
  };
  const pin = (collection: Collection | null) =>
    update.mutate(
      { id: entry.id, update: { pinnedCollectionId: collection?.id ?? null } },
      {
        onSuccess: () => {
          if (collection === null) {
            toast({ title: m.move_done({ name: m.move_no_collection() }) });
            return;
          }
          void similarFor(collection).then((preview) =>
            preview === undefined
              ? toast({ title: m.move_done({ name: collection.name }) })
              : setSimilar({ collection, preview }),
          );
        },
        onError: () => toast({ title: m.library_action_failed(), type: "error" }),
      },
    );
  return (
    <>
      {similar === undefined ? null : (
        <SimilarPrompt
          collection={similar.collection}
          recordingId={entry.id}
          preview={similar.preview}
          onClose={() => setSimilar(undefined)}
        />
      )}
      <ResponsiveMenu
        name="move"
        label={m.library_move_title()}
        trigger={
          <Button size="sm" variant="ghost" busy={update.isPending}>
            {inCollection ? m.library_move() : m.library_add_to_collection()}
          </Button>
        }
      >
        <MenuLabel>{m.library_move_title()}</MenuLabel>
        {data.collections.map((collection) => (
          <MenuItem
            key={collection.id}
            icon={<Icon icon={FolderIcon} size={16} />}
            disabled={collection.id === entry.group.collectionId}
            onSelect={() => pin(collection)}
          >
            {collection.name}
          </MenuItem>
        ))}
        {entry.pinnedCollectionId === undefined ? null : (
          <MenuItem onSelect={() => pin(null)}>{m.move_no_collection()}</MenuItem>
        )}
        {/* A new collection starts from the automatic group the recording sits in today. */}
        {data.isAdmin && !inCollection ? (
          <>
            <MenuSeparator />
            <MenuItem
              icon={<Icon icon={AddIcon} size={16} />}
              link={{
                to: "/recordings/collections/new",
                search: { from: groupKeyOf(entry, pathLabels()) },
              }}
            >
              {m.library_new_from_this()}
            </MenuItem>
          </>
        ) : null}
      </ResponsiveMenu>
    </>
  );
}
