/**
 * Release versions of the server and its clients, which are released together under one number
 * (`0.1.12`, `0.2.0-rc.1`). A client follows the server it talks to: a server newer than the
 * client offers its release, and a client older than the oldest version the server still serves
 * has to update; a client newer than its server is offered nothing.
 */

/** A version split into its numbers and its prerelease identifiers (empty for a release). */
interface ParsedVersion {
  readonly core: readonly [number, number, number];
  readonly pre: readonly string[];
}

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u;

const parseVersion = (version: string): ParsedVersion | undefined => {
  const match = VERSION.exec(version.trim());
  if (match === null) return undefined;
  const [, major, minor, patch, pre] = match;
  return {
    core: [Number(major), Number(minor), Number(patch)],
    pre: pre === undefined ? [] : pre.split("."),
  };
};

const NUMERIC = /^\d+$/u;

/** Semver precedence of two prerelease identifiers: numbers numerically and below words. */
const compareIdentifier = (a: string, b: string): number => {
  const aNumeric = NUMERIC.test(a);
  const bNumeric = NUMERIC.test(b);
  if (aNumeric && bNumeric) return Math.sign(Number(a) - Number(b));
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

/**
 * Semver precedence of two versions: negative when `a` is older, positive when newer, 0 when
 * the same. Numbers compare numerically (`0.10.0` is newer than `0.9.0`), a prerelease comes
 * before its release (`0.2.0-rc.1` < `0.2.0`), a leading `v` and build metadata are ignored.
 * Undefined when either is not a version.
 */
export const compareVersions = (a: string, b: string): number | undefined => {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (left === undefined || right === undefined) return undefined;
  for (let index = 0; index < 3; index++) {
    const difference = left.core[index]! - right.core[index]!;
    if (difference !== 0) return Math.sign(difference);
  }
  if (left.pre.length === 0 || right.pre.length === 0) {
    return Math.sign(right.pre.length - left.pre.length);
  }
  for (let index = 0; index < Math.min(left.pre.length, right.pre.length); index++) {
    const order = compareIdentifier(left.pre[index]!, right.pre[index]!);
    if (order !== 0) return order;
  }
  return Math.sign(left.pre.length - right.pre.length);
};

/**
 * What a client of `client` version needs, given its server's release: `Required` below the
 * oldest version the server serves, `Available` below the server's version, `Current` at it,
 * `ClientNewer` past it; `Unknown` when a version cannot be read.
 */
export type UpdateNeed = "Required" | "Available" | "Current" | "ClientNewer" | "Unknown";

/** {@link UpdateNeed} of a client against its server's `version` and `minimumVersion`. */
export const updateNeed = (
  client: string,
  release: { readonly version: string; readonly minimumVersion: string },
): UpdateNeed => {
  const toServer = compareVersions(client, release.version);
  const toMinimum = compareVersions(client, release.minimumVersion);
  if (toServer === undefined || toMinimum === undefined) return "Unknown";
  if (toMinimum < 0) return "Required";
  if (toServer < 0) return "Available";
  return toServer === 0 ? "Current" : "ClientNewer";
};
