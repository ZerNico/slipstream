import type { RecordingEntry, SimilarPreview } from "@slipstream/api";
import type { Collection, CollectionId } from "@slipstream/domain";
import { m } from "@slipstream/i18n";

/** A choice of the recording page's "Move to collection" sheet. */
export interface MoveChoice {
  /** The collection's id, or `"auto"` for "Where the matchers put it" (unpinning). */
  readonly value: CollectionId | "auto";
  readonly label: string;
}

/** The tick of the sheet: the collection it sits in today, `"none"` when in none. */
export const moveSelection = (entry: RecordingEntry): CollectionId | "none" =>
  entry.group.collectionId ?? "none";

/**
 * The collections a recording can move to, as the web's menu lists them; "Where the matchers
 * put it" only for a recording pinned by hand.
 */
export const moveChoices = (
  entry: RecordingEntry,
  collections: readonly Collection[],
): readonly MoveChoice[] => [
  ...collections.map((collection) => ({ value: collection.id, label: collection.name })),
  ...(entry.pinnedCollectionId === undefined
    ? []
    : [{ value: "auto" as const, label: m.move_no_collection() }]),
];

/**
 * Whether to ask "also move similar ones" after a move into `collection`: only someone who may
 * edit collections, and not for one that follows a series recording (the server refuses to widen
 * its conditions).
 */
export const mayAskSimilar = (admin: boolean, collection: Collection): boolean =>
  admin && collection.follows === undefined;

/** The question for the server's preview, or nothing when no other recording is like it. */
export const similarQuestion = (
  preview: SimilarPreview,
  collection: Pick<Collection, "name">,
): { readonly title: string; readonly message: string; readonly count: number } | undefined => {
  const items = [...preview.past, ...preview.future];
  if (items.length === 0) return undefined;
  return {
    title: m.similar_title({ count: items.length, name: collection.name }),
    message: m.similar_names({ titles: items.map((item) => item.title) }),
    count: items.length,
  };
};
