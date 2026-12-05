import { AppRelease } from "@slipstream/api";
import { compareVersions } from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import { Schema } from "effect";

/*
 * The release the server names (`GET /api/app/release`) is read with a plain request and only
 * the fields the app needs, never through the typed client of the whole API: it has to work
 * when an app too old for the rest of the API needs it most.
 */

/** How long asking the server for its release may take. */
const RELEASE_TIMEOUT_MS = 10_000;

const decodeRelease = Schema.decodeUnknownSync(AppRelease);

/** Reads a release answer; extra fields a newer server adds are ignored. Throws on anything else. */
export const readRelease = (json: unknown): AppRelease => decodeRelease(json);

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
export const fetchRelease = async (baseUrl: string): Promise<AppRelease> =>
  readRelease(JSON.parse(await fetchText(`${baseUrl}/api/app/release`)));

/** The release's `SHA256SUMS.txt`. */
export const fetchChecksums = (release: AppRelease): Promise<string> =>
  fetchText(release.checksumsUrl);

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
 * What a check finds: the server's release is newer (`Update`), the same (`Current`) or older
 * than the app (`AppNewer`); `Unknown` when either version cannot be read.
 */
export type CheckResult =
  | { readonly _tag: "Update"; readonly release: AppRelease }
  | { readonly _tag: "Current" }
  | { readonly _tag: "AppNewer"; readonly server: string }
  | { readonly _tag: "Unknown" };

/** Compares the server's release with the app's version. */
export const checkResult = (release: AppRelease, appVersion: string): CheckResult => {
  const order = compareVersions(release.version, appVersion);
  if (order === undefined) return { _tag: "Unknown" };
  if (order > 0) return { _tag: "Update", release };
  if (order < 0) return { _tag: "AppNewer", server: release.version };
  return { _tag: "Current" };
};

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
