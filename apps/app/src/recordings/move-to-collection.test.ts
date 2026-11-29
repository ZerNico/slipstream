import type { SimilarItem, SimilarPreview } from "@slipstream/api";
import { ChannelId, type Collection, CollectionId, RuleId } from "@slipstream/domain";
import { setLocale } from "@slipstream/i18n";
import { DateTime } from "effect";
import { beforeAll, describe, expect, it } from "vitest";
import { recording } from "../../tests/fixtures.ts";
import {
  mayAskSimilar,
  moveChoices,
  moveSelection,
  similarQuestion,
} from "./move-to-collection.ts";

beforeAll(() => setLocale("en"));

const formel: Collection = {
  id: CollectionId.make("formel-1"),
  name: "Formel 1",
  rank: 0,
  matcher: { channels: [], title: [], categories: [], weekdays: [] },
  labels: [],
  layout: { parts: [], path: [] },
  retention: { _tag: "KeepAll" },
};
const films: Collection = { ...formel, id: CollectionId.make("films"), name: "Films", rank: 1 };

const snooker = recording({ id: "snooker", channelId: "s1", start: 0, end: 1, state: "completed" });

const item = (title: string): SimilarItem => ({
  channelId: ChannelId.make("s1"),
  title,
  start: DateTime.makeUnsafe(0),
});
const preview = (past: readonly string[], future: readonly string[]): SimilarPreview => ({
  extension: { _tag: "AlreadyMatches" },
  past: past.map(item),
  future: future.map(item),
});

describe("moving a recording into a collection", () => {
  it("lists every collection, and Where the matchers put it only for a pinned recording", () => {
    expect(moveChoices(snooker, [formel, films]).map((choice) => choice.label)).toEqual([
      "Formel 1",
      "Films",
    ]);
    expect(moveSelection(snooker)).toBe("none");
    const pinned = {
      ...snooker,
      pinnedCollectionId: films.id,
      group: { ...snooker.group, collectionId: films.id },
    };
    expect(moveChoices(pinned, [formel, films]).map((choice) => choice.value)).toEqual([
      "formel-1",
      "films",
      "auto",
    ]);
    expect(moveSelection(pinned)).toBe("films");
  });

  it("asks about similar ones only an admin, and not for a collection that follows a series", () => {
    expect(mayAskSimilar(true, formel)).toBe(true);
    expect(mayAskSimilar(false, formel)).toBe(false);
    expect(mayAskSimilar(true, { ...formel, follows: { ruleId: RuleId.make("f1") } })).toBe(false);
  });

  it("asks nothing when the server found nothing like it", () => {
    expect(similarQuestion(preview([], []), formel)).toBeUndefined();
  });

  it("counts past and upcoming ones and names each title once", () => {
    const question = similarQuestion(
      preview(["Snooker: Halbfinale", "Snooker: Halbfinale", "Darts", "Tennis"], ["Golf"]),
      formel,
    );
    expect(question?.count).toBe(5);
    expect(question?.title).toBe('Move 5 similar recordings to "Formel 1" too?');
    expect(question?.message).toBe("Snooker: Halbfinale, Darts, Tennis, and 1 more");
  });
});
