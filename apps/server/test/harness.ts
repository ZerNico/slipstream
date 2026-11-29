/**
 * Starts a real server (Node HTTP on an ephemeral port, SQLite in a temp directory) for
 * round-trip tests, plus a small cookie-aware fetch client. A server can run on the state
 * directory of one stopped before (a restart), and on a clock a test moves on.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Clock, Context, Duration, Effect, Exit, Layer, References, Scope } from "effect";
import { HttpServer } from "effect/http";
import { OnlineArtwork } from "../src/artwork/online-artwork.ts";
import { writeRecordingFiles } from "../src/recordings/files.ts";
import { ServerConfig, type ServerSettings } from "../src/config.ts";
import { Db, type DbShape } from "../src/db/client.ts";
import { makeServer } from "../src/server.ts";
import { testSettings } from "./support.ts";

/** A running test server. */
export interface TestServer {
  readonly url: string;
  readonly root: string;
  readonly db: DbShape;
  /** Runs an effect against the server's services (database writes for seeding). */
  readonly run: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>;
  /** Runs one online artwork pass now instead of waiting for the background schedule. */
  readonly lookUpOnlineArtwork: () => Promise<void>;
  /** Writes finished recordings' files (and deletes orphans) now instead of every minute. */
  readonly writeRecordingFiles: () => Promise<void>;
  /** One of the server's services, to drive or inspect it directly. */
  readonly service: <I, S>(tag: Context.Key<I, S>) => S;
  /** Moves the server's clock on by `millis` (sleeps still take real time). */
  readonly advance: (millis: number) => void;
  /** Stops the server and keeps its state directory, for another server to start on. */
  readonly stop: () => Promise<void>;
  /** Stops the server and deletes its state. */
  readonly close: () => Promise<void>;
}

/** Where a test server keeps its state, and how its clock runs. */
export interface TestServerOptions {
  /** The state directory of a server stopped before (`stop`); a fresh one by default. */
  readonly root?: string;
  /** Starts the clock this far ahead of the real one (`advance` moves it on). */
  readonly clockOffset?: number;
}

/** A clock `shift.offset` ahead of the real one; sleeps take real time. */
const shiftedClock = (shift: { offset: number }): Clock.Clock => {
  const millis = () => Date.now() + shift.offset;
  return {
    currentTimeMillisUnsafe: millis,
    currentTimeMillis: Effect.sync(millis),
    currentTimeNanosUnsafe: () => BigInt(millis()) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(millis()) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => process.hrtime.bigint(),
    monotonicTimeNanos: Effect.sync(() => process.hrtime.bigint()),
    sleep: (duration) =>
      Effect.callback<void>((resume) => {
        const timer = setTimeout(() => resume(Effect.void), Duration.toMillis(duration));
        return Effect.sync(() => clearTimeout(timer));
      }),
  };
};

/** Starts the whole server with state in a fresh temp directory (or `options.root`). */
export const startTestServer = async (
  overrides: Partial<ServerSettings> = {},
  options: TestServerOptions = {},
): Promise<TestServer> => {
  const root = options.root ?? mkdtempSync(join(tmpdir(), "slipstream-http-"));
  const scope = Scope.makeUnsafe();
  const quiet = Layer.succeed(References.MinimumLogLevel, "Error");
  const shift = { offset: options.clockOffset ?? 0 };
  const clock = shiftedClock(shift);
  const stop = () => Effect.runPromise(Scope.close(scope, Exit.void));
  const close = async () => {
    await stop();
    rmSync(root, { recursive: true, force: true });
  };
  try {
    const context = await Effect.runPromise(
      Layer.build(
        makeServer().pipe(
          Layer.provideMerge(ServerConfig.layerWith(testSettings(root, overrides))),
          Layer.provide(quiet),
          Layer.provide(Layer.succeed(Clock.Clock, clock)),
        ),
      ).pipe(Scope.provide(scope)),
    );
    const address = Context.get(context, HttpServer.HttpServer).address;
    if (address._tag === "UnixPathAddress") throw new Error("expected a TCP address");
    return {
      url: `http://127.0.0.1:${address.port}`,
      root,
      db: Context.get(context, Db),
      run: (effect) =>
        Effect.runPromise(
          effect.pipe(
            Effect.provideService(References.MinimumLogLevel, "Error"),
            Effect.provideService(Clock.Clock, clock),
          ),
        ),
      lookUpOnlineArtwork: () =>
        Effect.runPromise(
          Context.get(context, OnlineArtwork)
            .pass({ lookups: 1000, gap: Duration.zero })
            .pipe(Effect.provideService(References.MinimumLogLevel, "Error")),
        ),
      writeRecordingFiles: () =>
        Effect.runPromise(
          writeRecordingFiles.pipe(
            Effect.provideContext(context),
            Effect.provideService(References.MinimumLogLevel, "Error"),
          ),
        ),
      // The server's own services are in its context; a test names one it knows is there.
      service: <I, S>(tag: Context.Key<I, S>) => Context.get(context as Context.Context<I>, tag),
      advance: (millis) => {
        shift.offset += millis;
      },
      stop,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
};

/** A fetch client that keeps cookies and sends the CSRF header like the web client must. */
export class Browser {
  readonly cookies = new Map<string, string>();
  readonly base: string;

  constructor(base: string) {
    this.base = base;
  }

  /** Sends a request; JSON bodies are encoded, `Set-Cookie` headers are remembered. */
  async request(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const csrf = this.cookies.get("slipstream_csrf");
    const response = await fetch(`${this.base}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(this.cookies.size === 0
          ? {}
          : { cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ") }),
        ...(csrf === undefined || method === "GET" ? {} : { "x-csrf-token": csrf }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const index = pair.indexOf("=");
      const name = pair.slice(0, index);
      const value = pair.slice(index + 1);
      if (/expires=Thu, 01 Jan 1970/i.test(line) || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    const json: unknown = text === "" ? undefined : safeJson(text);
    return { status: response.status, headers: response.headers, text, json };
  }
}

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
