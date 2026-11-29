/**
 * Stored settings: nothing stored is the shipped defaults, a saved value reads back, and one
 * that does not decode is an error naming its key, never quietly the defaults.
 */
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { PlaybackSettings } from "@slipstream/api";
import { decodeStoredSetting, initialPlaybackSettings } from "../src/settings/service.ts";

const setting = {
  codec: Schema.fromJsonString(
    Schema.toCodecJson(PlaybackSettings.mapFields(({ detected: _detected, ...rest }) => rest)),
  ),
  initial: initialPlaybackSettings,
};
const read = (value: string | undefined) => decodeStoredSetting("playback", setting, value);

describe("stored settings", () => {
  it("are the defaults while nothing is stored, and read back what was saved", () => {
    expect(Effect.runSync(read(undefined))).toEqual(initialPlaybackSettings);
    const saved = JSON.stringify({ ...initialPlaybackSettings, pictureConversions: "auto" });
    expect(Effect.runSync(read(saved)).pictureConversions).toBe("auto");
  });

  it("refuse a value that does not decode, naming its key", () => {
    const error = Effect.runSync(Effect.flip(read('{"pictureConversions":"many"}')));
    expect(error).toMatchObject({ _tag: "StoredSettingInvalid", key: "playback" });
    expect(error.message).toContain('The stored setting "playback" does not decode');
  });
});
