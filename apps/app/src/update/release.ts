import { ClientDownload } from "@slipstream/api";
import { updateNeed } from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import { Option, Schema } from "effect";

/*
 * The release the server names (`GET /api/clients/release`) is read with a plain request and
 * only the fields the app needs, never through the typed client of the whole API: it has to work
 * when an app too old for the rest of the API needs it most.
 */

/** How long asking the server for its release may take. */
const RELEASE_TIMEOUT_MS = 10_000;

/** The release as the app reads it: versions, and the Android APK when the server lists one. */
export interface Release {
  readonly version: string;
  readonly minimumVersion: string;
  /** The APK and its checksums; undefined when the release lists no Android APK. */
  readonly apk: { readonly url: string; readonly checksumsUrl: string | undefined } | undefined;
}

/** The envelope only: downloads are read one by one, so one this app cannot read is skipped. */
const Envelope = Schema.Struct({
  version: Schema.String,
  minimumVersion: Schema.String,
  downloads: Schema.Array(Schema.Unknown),
});
const decodeEnvelope = Schema.decodeUnknownSync(Envelope);
const decodeDownload = Schema.decodeUnknownOption(ClientDownload);

/**
 * Reads a release answer: the versions, and the first download for Android as an APK. Extra
 * fields and downloads for other platforms or formats a newer server adds are ignored. Throws
 * when the versions are missing.
 */
export const readRelease = (json: unknown): Release => {
  const envelope = decodeEnvelope(json);
  const apk = envelope.downloads
    .map((download) => decodeDownload(download))
    .flatMap((download) => (Option.isSome(download) ? [download.value] : []))
    .find((download) => download.platform === "android" && download.format === "apk");
  return {
    version: envelope.version,
    minimumVersion: envelope.minimumVersion,
    apk: apk === undefined ? undefined : { url: apk.url, checksumsUrl: apk.checksumsUrl },
  };
};

/** Fetches `url` as text, aborted after {@link RELEASE_TIMEOUT_MS}; throws on a non-2xx answer. */
const fetchText = async (url: string): Promise<string> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RELEASE_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
};

/** The release the server at `baseUrl` (an origin, the API under `/api`) goes with. */
export const fetchRelease = async (baseUrl: string): Promise<Release> =>
  readRelease(JSON.parse(await fetchText(`${baseUrl}/api/clients/release`)));

/** A checksums file (`SHA256SUMS.txt`). */
export const fetchChecksums = (checksumsUrl: string): Promise<string> => fetchText(checksumsUrl);

/** The APK's file name, the last part of its URL (`slipstream-0.1.13.apk`). */
export const apkFileName = (apkUrl: string): string => {
  const path = apkUrl.split(/[?#]/u)[0] ?? "";
  return decodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
};

/**
 * The SHA-256 `sha256sum` lists for `fileName` (`<hex>  <name>`, or `<hex> *<name>` in binary
 * mode), lowercase; undefined when the file is not listed.
 */
export const checksumFor = (sums: string, fileName: string): string | undefined => {
  for (const line of sums.split(/\r?\n/u)) {
    const match = /^([0-9a-fA-F]{64}) [ *](.+)$/u.exec(line.trim());
    if (match !== null && match[2] === fileName) return match[1]!.toLowerCase();
  }
  return undefined;
};

/**
 * What a check finds: the server's release is newer (`Update`; `required` when this app is older
 * than the oldest version the server serves), the same (`Current`) or older than the app
 * (`AppNewer`); `Unknown` when a version cannot be read.
 */
export type CheckResult =
  | { readonly _tag: "Update"; readonly release: Release; readonly required: boolean }
  | { readonly _tag: "Current" }
  | { readonly _tag: "AppNewer"; readonly server: string }
  | { readonly _tag: "Unknown" };

/** Compares the server's release with the app's version. */
export const checkResult = (release: Release, appVersion: string): CheckResult => {
  switch (updateNeed(appVersion, release)) {
    case "Required":
      return { _tag: "Update", release, required: true };
    case "Available":
      return { _tag: "Update", release, required: false };
    case "Current":
      return { _tag: "Current" };
    case "ClientNewer":
      return { _tag: "AppNewer", server: release.version };
    case "Unknown":
      return { _tag: "Unknown" };
  }
};

/**
 * Whether a check that found an update opens the prompt by itself (on start, back in the
 * foreground): always when the update is required; when it is only available, if this app can
 * install it itself (a store build is updated by its store) and it was not put off for later.
 */
export const promptsByItself = (
  result: { readonly release: Release; readonly required: boolean },
  canSelfUpdate: boolean,
  putOff: ReadonlySet<string>,
): boolean =>
  result.required ||
  (canSelfUpdate && result.release.apk !== undefined && !putOff.has(result.release.version));

/** Why an update did not go through. */
export type UpdateProblem =
  | { readonly _tag: "Download" }
  | { readonly _tag: "Checksum" }
  | { readonly _tag: "NoChecksum" }
  | { readonly _tag: "Permission" }
  | { readonly _tag: "Cancelled" }
  | { readonly _tag: "Conflict" }
  | { readonly _tag: "Storage" }
  | { readonly _tag: "Install"; readonly reason: string }
  | { readonly _tag: "Unavailable" };

/** The native module's error as a problem, from its code (`ERR_CHECKSUM`) and message. */
export const problemFrom = (error: unknown): UpdateProblem => {
  const code =
    typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  const message = error instanceof Error ? error.message : String(error);
  switch (code) {
    case "ERR_CHECKSUM":
      return { _tag: "Checksum" };
    case "ERR_INSTALL_PERMISSION":
      return { _tag: "Permission" };
    case "ERR_INSTALL_CANCELLED":
      return { _tag: "Cancelled" };
    case "ERR_INSTALL_CONFLICT":
      return { _tag: "Conflict" };
    case "ERR_INSTALL_STORAGE":
      return { _tag: "Storage" };
    case "ERR_INSTALL_BLOCKED":
    case "ERR_INSTALL_FAILED":
      return { _tag: "Install", reason: message };
    default:
      return { _tag: "Download" };
  }
};

/** What the sheet says about a problem. */
export const problemText = (problem: UpdateProblem): string => {
  switch (problem._tag) {
    case "Download":
      return m.update_failed_download();
    case "Checksum":
      return m.update_failed_checksum();
    case "NoChecksum":
      return m.update_failed_no_checksum();
    case "Permission":
      return m.update_failed_permission();
    case "Cancelled":
      return m.update_failed_cancelled();
    case "Conflict":
      return m.update_failed_conflict();
    case "Storage":
      return m.update_failed_storage();
    case "Install":
      return m.update_failed_install({ reason: problem.reason });
    case "Unavailable":
      return m.update_failed_unavailable();
  }
};

/** The download's line: percent when the size is known, else megabytes so far. */
export const progressText = (received: number, total: number | undefined): string =>
  total !== undefined && total > 0
    ? m.update_downloading({ percent: Math.min(100, Math.floor((received / total) * 100)) })
    : m.update_downloading_size({ megabytes: Math.floor(received / 1024 ** 2) });

/** How long after a check coming back to the app checks again. */
export const RECHECK_MS = 30 * 60_000;

/** Whether coming back to the app should check again: never before {@link RECHECK_MS}. */
export const dueForCheck = (lastCheck: number | undefined, now: number): boolean =>
  lastCheck === undefined || now - lastCheck >= RECHECK_MS;
