// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlaybackSession } from "@slipstream/api";
import { MINUTE, PlaybackSessionId, RecordingId } from "@slipstream/domain";
import type { Api, SlipstreamClient } from "~/api/client.ts";
import { ApiProvider } from "~/api/context.tsx";
import { renderWithApi, type Rendered } from "~/test/render.tsx";
import { browserCapabilities } from "./capabilities.ts";
import { useHlsPlayback } from "./use-hls-playback.ts";
import { usePlaybackSession } from "./use-playback-session.ts";

/*
 * hls.js stands in as a fake: happy-dom has no Media Source Extensions, and what is tested is
 * what the hook asks of hls.js (which URL, a reload or not, a retry), not hls.js itself.
 */
const fake = vi.hoisted(() => ({ supported: false, instances: [] as FakeHls[] }));

interface FakeHls {
  readonly loaded: string[];
  levels: unknown[];
  startLevel: number | undefined;
  destroyed: boolean;
  emit: (event: string, data: unknown) => void;
}

vi.mock("hls.js", () => {
  class Hls implements FakeHls {
    static isSupported = () => fake.supported;
    readonly loaded: string[] = [];
    levels: unknown[] = [];
    startLevel: number | undefined = undefined;
    latestLevelDetails: { live: boolean } | undefined = undefined;
    liveSyncPosition = null;
    destroyed = false;
    private readonly handlers = new Map<string, ((event: string, data: unknown) => void)[]>();
    constructor() {
      fake.instances.push(this);
    }
    on(event: string, handler: (event: string, data: unknown) => void) {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
    }
    emit(event: string, data: unknown) {
      for (const handler of this.handlers.get(event) ?? []) handler(event, data);
    }
    loadSource(url: string) {
      this.loaded.push(url);
    }
    attachMedia() {}
    recoverMediaError() {}
    destroy() {
      this.destroyed = true;
    }
  }
  const names = [
    "LEVEL_LOADED",
    "MANIFEST_PARSED",
    "LEVEL_SWITCHED",
    "AUDIO_TRACKS_UPDATED",
    "AUDIO_TRACK_SWITCHED",
    "SUBTITLE_TRACKS_UPDATED",
    "SUBTITLE_TRACK_SWITCH",
    "ERROR",
  ];
  return {
    default: Hls,
    Events: Object.fromEntries(names.map((name) => [name, name])),
    ErrorTypes: { NETWORK_ERROR: "networkError", MEDIA_ERROR: "mediaError" },
  };
});

let rendered: Rendered | undefined;
afterEach(async () => {
  await rendered?.unmount();
  rendered = undefined;
  fake.supported = false;
  fake.instances.length = 0;
  vi.useRealTimers();
});

/** Opens a session for a finished recording and shows what came back. */
function Session() {
  const { query, session } = usePlaybackSession(
    { _tag: "Recording", recordingId: RecordingId.make("presse-qualifying") },
    { _tag: "Auto" },
  );
  return (
    <p>
      <span data-testid="status">{query.status}</span>
      <span data-testid="url">{session?.playlistUrl ?? ""}</span>
      <span data-testid="start">{session?.startAt === undefined ? "none" : "set"}</span>
    </p>
  );
}

/** A player without Media Source Extensions or native HLS (happy-dom has neither). */
function Player() {
  const { videoRef, status } = useHlsPlayback("/hls/test.m3u8", { kind: "start" });
  return (
    <div>
      <video ref={videoRef} />
      <span data-testid="playback">{status}</span>
    </div>
  );
}

const text = (id: string) => rendered?.host.querySelector(`[data-testid="${id}"]`)?.textContent;

describe("playback hooks", () => {
  it("opens a playback session with the browser's capabilities", async () => {
    rendered = await renderWithApi(<Session />);
    await rendered.waitFor(() => expect(text("status")).toBe("success"));
    expect(text("url")).toContain(".m3u8");
    // Without Media Source Extensions the probe reports nothing it can decode, never throws.
    expect(browserCapabilities().video).toEqual([]);
  });

  it("says unsupported where neither hls.js nor native HLS can play", async () => {
    rendered = await renderWithApi(<Player />);
    await rendered.waitFor(() => expect(text("playback")).toBe("unsupported"));
  });
});

/** Mounts `ui` against `api`; returns its host and how to render again or unmount. */
const mount = async (ui: ReactNode, api: Api) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const render = (next: ReactNode) =>
    act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <ApiProvider api={api}>{next}</ApiProvider>
        </QueryClientProvider>,
      );
    });
  await render(ui);
  return {
    render,
    text: (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent,
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
      client.clear();
    },
  };
};

/** Moves the fake clock on and lets React and the promises it started settle. */
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

/** One session answer: the playlist with token `t<token>`. */
const answer = (token: number): PlaybackSession => ({
  id: PlaybackSessionId.make("session-1"),
  playlistUrl: `/hls/recordings/r1.m3u8?token=t${token}`,
});

/** A server that answers every update with a new token, counting them. */
const tokenServer = () => {
  const calls = { updates: 0 };
  // Only the three calls a session makes; the rest of the client is never reached.
  const client: SlipstreamClient = Object.assign(Object.create(null), {
    playback: {
      createSession: () => Effect.sync(() => answer(0)),
      updateSession: () =>
        Effect.sync(() => {
          calls.updates += 1;
          return answer(calls.updates);
        }),
      endSession: () => Effect.void,
    },
  });
  const api: Api = {
    call: (f) => Effect.runPromise(f(client)),
    events: () => () => {},
    dispose: async () => {},
  };
  return { api, calls };
};

/** An API nothing in the hls.js tests calls. */
const noApi: Api = {
  call: () => Promise.reject(new Error("not called")),
  events: () => () => {},
  dispose: async () => {},
};

describe("playlist token", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 10, 23, 20) });
  });

  it("is kept for as long as the session plays: nothing renews it", async () => {
    const { api, calls } = tokenServer();
    const view = await mount(<Session />, api);
    await advance(0);
    expect(view.text("url")).toBe("/hls/recordings/r1.m3u8?token=t0");
    await advance(6 * 60 * MINUTE);
    expect(calls.updates).toBe(0);
    expect(view.text("url")).toBe("/hls/recordings/r1.m3u8?token=t0");
    await view.unmount();
  });
});

/** A session for a recording asking for `language`, showing its playlist. */
function LanguageSession({ language }: { language: string | null }) {
  const { session } = usePlaybackSession(
    { _tag: "Recording", recordingId: RecordingId.make("bilingual") },
    { _tag: "Auto" },
    0,
    language,
  );
  return <span data-testid="url">{session?.playlistUrl ?? ""}</span>;
}

/** A server that records what sessions were opened and updated with. */
const languageServer = () => {
  const created: unknown[] = [];
  const updates: unknown[] = [];
  const client: SlipstreamClient = Object.assign(Object.create(null), {
    playback: {
      createSession: (request: { payload: unknown }) =>
        Effect.sync(() => {
          created.push(request.payload);
          return answer(0);
        }),
      updateSession: (request: { payload: unknown }) =>
        Effect.sync(() => {
          updates.push(request.payload);
          return answer(updates.length);
        }),
      endSession: () => Effect.void,
    },
  });
  const api: Api = {
    call: (f) => Effect.runPromise(f(client)),
    events: () => () => {},
    dispose: async () => {},
  };
  return { api, created, updates };
};

describe("audio language", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 10, 23, 20) });
  });

  it("opens the session with the wanted language and sends a change as an update", async () => {
    const { api, created, updates } = languageServer();
    const view = await mount(<LanguageSession language="de" />, api);
    await advance(0);
    expect(created).toEqual([expect.objectContaining({ audioLanguage: "de" })]);
    expect(updates).toEqual([]);
    await view.render(<LanguageSession language="en" />);
    await advance(0);
    expect(updates).toEqual([{ audioLanguage: "en" }]);
    // The answer is the playlist for the new language.
    expect(view.text("url")).toBe("/hls/recordings/r1.m3u8?token=t1");
    // Back to the first track: null, so the server forgets the earlier one.
    await view.render(<LanguageSession language={null} />);
    await advance(0);
    expect(updates).toEqual([{ audioLanguage: "en" }, { audioLanguage: null }]);
    await view.unmount();
  });

  it("asks for no language when the first track is wanted", async () => {
    const { api, created, updates } = languageServer();
    const view = await mount(<LanguageSession language={null} />, api);
    await advance(0);
    expect(created).toHaveLength(1);
    expect(created[0]).not.toHaveProperty("audioLanguage");
    expect(updates).toEqual([]);
    await view.unmount();
  });
});

/** A live player on `src`. */
function Harness({ src }: { src: string }) {
  const { videoRef, status, levelBitrate } = useHlsPlayback(src, { kind: "live" });
  return (
    <div>
      <video ref={videoRef} />
      <span data-testid="playback">{status}</span>
      <span data-testid="level">{levelBitrate ?? ""}</span>
    </div>
  );
}

const first = "/hls/live/ard.m3u8?session=s&token=t0";

/** Sets what the video element reports as paused (happy-dom never plays). */
const setPaused = (video: HTMLVideoElement, paused: boolean) =>
  Object.defineProperty(video, "paused", { value: paused, configurable: true });

/** The one hls.js instance the player made. */
const onlyHls = (): FakeHls => {
  expect(fake.instances).toHaveLength(1);
  const [hls] = fake.instances;
  if (hls === undefined) throw new Error("no hls.js instance");
  return hls;
};

describe("hls.js playback", () => {
  beforeEach(() => {
    fake.supported = true;
  });

  it("keeps playing the same playlist with another token, and loads another playlist", async () => {
    const view = await mount(<Harness src={first} />, noApi);
    const hls = onlyHls();
    expect(hls.loaded).toEqual([first]);

    await view.render(<Harness src="/hls/live/ard.m3u8?session=s&token=t9" />);
    // Still the one instance and the one load: the picture never blinks.
    expect(onlyHls()).toBe(hls);
    expect(hls.destroyed).toBe(false);
    expect(hls.loaded).toHaveLength(1);

    // Another playlist altogether loads afresh.
    await view.render(<Harness src="/hls/live/zdf.m3u8?session=s&token=t0" />);
    expect(fake.instances).toHaveLength(2);
    expect(hls.destroyed).toBe(true);
    await view.unmount();
  });

  it("loads another playlist paused when it was paused, playing when it was playing", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      setPaused(this as HTMLVideoElement, false);
      return Promise.resolve();
    });
    const view = await mount(<Harness src={first} />, noApi);
    await act(async () => onlyHls().emit("MANIFEST_PARSED", {}));
    expect(play).toHaveBeenCalledTimes(1);

    // Paused, then another quality: the new playlist stays paused.
    const video = document.querySelector("video");
    if (video === null) throw new Error("no video");
    setPaused(video, true);
    await view.render(<Harness src="/hls/live/ard/a1.m3u8?session=s&token=t1" />);
    await act(async () => fake.instances[1]?.emit("MANIFEST_PARSED", {}));
    expect(play).toHaveBeenCalledTimes(1);

    // Playing, another playlist plays on.
    setPaused(video, false);
    await view.render(<Harness src="/hls/live/ard/a2.m3u8?session=s&token=t2" />);
    await act(async () => fake.instances[2]?.emit("MANIFEST_PARSED", {}));
    expect(play).toHaveBeenCalledTimes(2);
    await view.unmount();
    play.mockRestore();
  });

  it("starts on the first rung listed and says which rung plays as it adapts", async () => {
    const view = await mount(<Harness src={first} />, noApi);
    const hls = onlyHls();
    // hls.js sorts rungs by bandwidth; the first listed (the server's default) is the best.
    hls.levels = [{ maxBitrate: 2_200_000 }, { maxBitrate: 4_400_000 }, { maxBitrate: 8_900_000 }];
    await act(async () => hls.emit("MANIFEST_PARSED", { firstLevel: 2 }));
    expect(hls.startLevel).toBe(2);
    await act(async () => hls.emit("LEVEL_SWITCHED", { level: 2 }));
    expect(view.text("level")).toBe("8900000");
    // The bandwidth drops: hls.js steps down by itself, and the player follows.
    await act(async () => hls.emit("LEVEL_SWITCHED", { level: 0 }));
    expect(view.text("level")).toBe("2200000");
    await view.unmount();
  });

  it("fails on a refused playlist or segment", async () => {
    const view = await mount(<Harness src={first} />, noApi);
    const hls = onlyHls();
    const refused = {
      fatal: true,
      type: "networkError",
      details: "fragLoadError",
      response: { code: 403, text: "Forbidden" },
    };
    await act(async () => hls.emit("ERROR", refused));
    expect(hls.destroyed).toBe(true);
    expect(view.text("playback")).toBe("failed");
    await view.unmount();
  });
});
