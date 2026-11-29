/**
 * Household settings (SPEC 7.7, 7.4): the default extra time with its channel and
 * category overrides, the artwork order, and the server's playback settings. Everyone reads
 * them; admins save. Values live as JSON in the `settings` table and are the shipped defaults
 * until someone saves. A stored value that does not decode is an error, never quietly the
 * defaults: the server refuses to start with it (`checkStoredSettings`), and a read dies.
 *
 * Changing a default never rewrites existing rules or scheduled recordings: the default is read
 * when a one-off recording is created without its own padding.
 */
import { and, eq, inArray } from "drizzle-orm";
import { Context, Data, Effect, Layer, Schema } from "effect";
import {
  InvalidInput,
  NotFound,
  PlaybackSettings,
  RecordingSettings,
  type InputProblem,
} from "@slipstream/api";
import {
  defaultArtworkOrder,
  defaultPictureConversionLimit,
  extraTimeDefaultsProblems,
  initialExtraTimeDefaults,
  initialLiveKeep,
  LiveKeep,
  type User,
} from "@slipstream/domain";
import { requireAdmin } from "../auth/service.ts";
import { type Database, Db } from "../db/client.ts";
import { toInstant } from "../db/codec.ts";
import { channels, settings } from "../db/schema.ts";
import { Hardware } from "../system/hardware.ts";
import { liveChannel } from "../channels/lineup.ts";

const RECORDING_KEY = "recording";
const PLAYBACK_KEY = "playback";
const LIVE_KEY = "live";

/** What Settings › Recording ships with: 2 minutes early, 10 after, guide image then frame. */
export const initialRecordingSettings: RecordingSettings = {
  extraTime: initialExtraTimeDefaults,
  artworkOrder: defaultArtworkOrder,
};

/** The stored part of the playback settings; `detected` comes from the hardware probe. */
const StoredPlayback = PlaybackSettings.mapFields(({ detected: _detected, ...rest }) => rest);
type StoredPlayback = typeof StoredPlayback.Type;

/**
 * Playback defaults: hardware acceleration when it works, quality first, no limit on picture
 * conversions, automatic quality.
 */
export const initialPlaybackSettings: StoredPlayback = {
  hardwareAcceleration: "auto",
  preference: "quality",
  pictureConversions: defaultPictureConversionLimit,
  quality: { home: "auto", away: "auto", mobile: "auto" },
};

const LiveJson = Schema.fromJsonString(Schema.toCodecJson(LiveKeep));
const RecordingJson = Schema.fromJsonString(Schema.toCodecJson(RecordingSettings));
const StoredPlaybackJson = Schema.fromJsonString(Schema.toCodecJson(StoredPlayback));

/** A value in the `settings` table that does not decode as the setting it is stored under. */
export class StoredSettingInvalid extends Data.TaggedError("StoredSettingInvalid")<{
  readonly key: string;
  readonly message: string;
}> {}

/**
 * The settings with a fixed shape, by key: how each decodes and what it is while nothing is
 * stored. (Online artwork keeps its own key, `tmdb`.)
 */
const shaped = {
  [RECORDING_KEY]: { codec: RecordingJson, initial: initialRecordingSettings },
  [PLAYBACK_KEY]: { codec: StoredPlaybackJson, initial: initialPlaybackSettings },
  [LIVE_KEY]: { codec: LiveJson, initial: initialLiveKeep },
} as const;

/**
 * The setting stored under `key` as `value`: the shipped default when nothing is stored, and a
 * {@link StoredSettingInvalid} naming the key when what is stored does not decode.
 */
export const decodeStoredSetting = <A>(
  key: string,
  setting: { readonly codec: Schema.Codec<A, string>; readonly initial: A },
  value: string | undefined,
): Effect.Effect<A, StoredSettingInvalid> =>
  value === undefined
    ? Effect.succeed(setting.initial)
    : Schema.decodeUnknownEffect(setting.codec)(value).pipe(
        Effect.mapError(
          (error) =>
            new StoredSettingInvalid({
              key,
              message: `The stored setting "${key}" does not decode: ${error.message}. Save it again in Settings, or delete its row from the settings table to use the defaults.`,
            }),
        ),
      );

const storedValue = (db: Database, key: string) =>
  db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key))
    .pipe(
      Effect.map((rows) => rows[0]?.value),
      Effect.orDie,
    );

/** Reads and decodes one shaped setting; one that does not decode dies, naming its key. */
const readShaped = <K extends keyof typeof shaped>(db: Database, key: K) =>
  Effect.flatMap(storedValue(db, key), (value) =>
    decodeStoredSetting<(typeof shaped)[K]["initial"]>(key, shaped[key], value).pipe(Effect.orDie),
  );

/**
 * Checks every shaped setting at startup, so a value that does not decode stops the server
 * with a line naming it instead of turning up later as a failed request.
 */
export const checkStoredSettings = (db: Database) =>
  Effect.forEach(
    Object.entries(shaped),
    ([key, setting]) =>
      Effect.flatMap(storedValue(db, key), (value) =>
        decodeStoredSetting<unknown>(key, setting, value),
      ),
    { discard: true },
  ).pipe(
    Effect.tapError((error) => Effect.logError(error.message)),
    Effect.orDie,
  );

/**
 * The saved Live TV settings, or the defaults while nothing is saved. The recorder reads them
 * each time a viewer leaves (`LiveKeepPolicyLive`).
 */
export const loadLiveKeep = (db: Database): Effect.Effect<LiveKeep> => readShaped(db, LIVE_KEY);

/** The problems of a recording settings payload, paths as the form shows them. */
export const recordingSettingsProblems = (input: RecordingSettings): Array<InputProblem> => [
  ...extraTimeDefaultsProblems(input.extraTime).map((problem) => ({
    path: `extraTime.overrides.${problem.index}`,
    code: problem._tag === "DuplicateChannel" ? "duplicateChannel" : "duplicateCategory",
  })),
  ...(new Set(input.artworkOrder).size === input.artworkOrder.length
    ? []
    : [{ path: "artworkOrder", code: "duplicateSource" }]),
];

const makeSettings = Effect.gen(function* () {
  const { write, read } = yield* Db;
  const hardware = yield* Hardware;
  yield* checkStoredSettings(read);

  const stored = (key: string) => storedValue(read, key);

  const store = (key: string, value: string) =>
    write
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } })
      .pipe(Effect.asVoid, Effect.orDie);

  /** The saved recording settings, or the defaults while nothing is saved. */
  const recording: Effect.Effect<RecordingSettings> = readShaped(read, RECORDING_KEY);

  const saveRecording = Effect.fn("Settings.saveRecording")(function* (
    actor: User,
    input: RecordingSettings,
  ) {
    yield* requireAdmin(actor);
    const problems = recordingSettingsProblems(input);
    if (problems.length > 0) return yield* new InvalidInput({ problems });
    const channelIds = [
      ...new Set(
        input.extraTime.overrides.flatMap((override) =>
          override._tag === "Channel" ? [override.channelId as string] : [],
        ),
      ),
    ];
    if (channelIds.length > 0) {
      const rows = yield* read
        .select({ id: channels.id })
        .from(channels)
        .where(and(inArray(channels.id, channelIds), liveChannel))
        .pipe(Effect.orDie);
      const known = new Set(rows.map((row) => row.id));
      const unknown = channelIds.find((id) => !known.has(id));
      if (unknown !== undefined) return yield* new NotFound({ entity: "channel", id: unknown });
    }
    yield* store(RECORDING_KEY, Schema.encodeSync(RecordingJson)(input));
    return input;
  });

  /** What the startup probe found, for "Hardware acceleration · Details". */
  const detected = Effect.gen(function* () {
    const caps = yield* hardware.caps;
    const at = yield* hardware.detectedAt;
    if (caps === undefined || at === undefined) return undefined;
    const [best] = caps.encoders;
    return best === undefined
      ? { name: "software", ok: false, testedAt: toInstant(at) }
      : {
          name: best.encoder,
          ok: true,
          testedAt: toInstant(at),
          detail: `${best.codecs.join(", ")} · ${best.rateControl.join(", ")}`,
        };
  });

  const playback = Effect.gen(function* () {
    const saved = yield* readShaped(read, PLAYBACK_KEY);
    const probe = yield* detected;
    return {
      ...saved,
      ...(probe === undefined ? {} : { detected: probe }),
    } satisfies PlaybackSettings;
  });

  const savePlayback = Effect.fn("Settings.savePlayback")(function* (
    actor: User,
    input: PlaybackSettings,
  ) {
    yield* requireAdmin(actor);
    // The probe's result belongs to the server; a client cannot overwrite it.
    const { detected: _ignored, ...rest } = input;
    yield* store(PLAYBACK_KEY, Schema.encodeSync(StoredPlaybackJson)(rest));
    return yield* playback;
  });

  const saveLive = Effect.fn("Settings.saveLive")(function* (actor: User, input: LiveKeep) {
    yield* requireAdmin(actor);
    yield* store(LIVE_KEY, Schema.encodeSync(LiveJson)(input));
    return input;
  });

  return {
    recording,
    saveRecording,
    playback,
    savePlayback,
    /** Live TV after its viewers leave; the defaults until an admin saves. */
    live: loadLiveKeep(read),
    saveLive,
    /** The raw value stored under `key`, for services that keep a setting of their own. */
    stored,
    /** Stores a raw value under `key`. */
    store,
    /** Removes what is stored under `key`. */
    forget: (key: string) =>
      write.delete(settings).where(eq(settings.key, key)).pipe(Effect.asVoid, Effect.orDie),
  };
});

/** Household settings. */
export class Settings extends Context.Service<Settings, Effect.Success<typeof makeSettings>>()(
  "@slipstream/server/Settings",
) {
  static readonly layer = Layer.effect(Settings, makeSettings);
}
