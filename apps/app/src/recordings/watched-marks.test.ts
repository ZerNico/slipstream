import { setLocale } from "@slipstream/i18n";
import { beforeAll, describe, expect, it } from "vitest";
import { recording } from "../../tests/fixtures.ts";
import { markRows } from "./watched-marks.ts";

beforeAll(() => setLocale("en"));

const entry = (
  id: string,
  options: { watched?: boolean; positionMillis?: number; state?: string },
) => recording({ id, channelId: "c1", start: 0, end: 1, state: "completed", ...options });

describe("markRows", () => {
  it("offers Mark as watched for a new recording, and Mark as unwatched once watched", () => {
    expect(markRows([entry("a", {})], false).map((row) => [row.title, row.icon])).toEqual([
      ["Mark as watched", "check"],
    ]);
    expect(markRows([entry("a", { watched: true })], false).map((row) => row.title)).toEqual([
      "Mark as unwatched",
    ]);
  });

  it("offers both for a started recording, and nothing for a scheduled one", () => {
    expect(markRows([entry("a", { positionMillis: 5_000 })], false).map((row) => row.mark)).toEqual(
      ["watched", "unwatched"],
    );
    expect(markRows([entry("a", { state: "scheduled" })], false)).toEqual([]);
  });

  it("marks only the recordings of a group that change", () => {
    const rows = markRows(
      [entry("new", {}), entry("seen", { watched: true }), entry("later", { state: "scheduled" })],
      true,
    );
    expect(rows.map((row) => [row.title, row.done, row.recordingIds])).toEqual([
      ["Mark all as watched", "All marked as watched", ["new"]],
      ["Mark all as unwatched", "All marked as unwatched", ["seen"]],
    ]);
  });
});
