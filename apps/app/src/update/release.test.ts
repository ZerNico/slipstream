import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "@slipstream/i18n";
import {
  apkFileName,
  checkResult,
  checksumFor,
  dueForCheck,
  problemFrom,
  problemText,
  progressText,
  readRelease,
  RECHECK_MS,
} from "./release.ts";

afterEach(() => setLocale("en"));

const release = {
  version: "0.1.13",
  apkUrl: "https://github.com/ZerNico/slipstream/releases/download/v0.1.13/slipstream-0.1.13.apk",
  checksumsUrl: "https://github.com/ZerNico/slipstream/releases/download/v0.1.13/SHA256SUMS.txt",
};

const hash = "a".repeat(40) + "0123456789ABCDEF01234567";

describe("readRelease", () => {
  it("reads the three fields and ignores what a newer server adds", () => {
    expect(readRelease({ ...release, notes: "New", minimumApp: "0.1.0" })).toEqual(release);
  });

  it("refuses an answer without them", () => {
    expect(() => readRelease({ version: "0.1.13" })).toThrow(/apkUrl/u);
    expect(() => readRelease("0.1.13")).toThrow(/Expected/u);
  });
});

describe("checkResult", () => {
  it("offers a newer server's release, and nothing otherwise", () => {
    expect(checkResult(release, "0.1.12")).toEqual({ _tag: "Update", release });
    expect(checkResult(release, "0.1.13")).toEqual({ _tag: "Current" });
    expect(checkResult(release, "0.2.0")).toEqual({ _tag: "AppNewer", server: "0.1.13" });
    expect(checkResult({ ...release, version: "unknown" }, "0.1.12")).toEqual({ _tag: "Unknown" });
  });
});

describe("checksumFor", () => {
  it("finds the APK's line in sha256sum's output, text or binary mode", () => {
    const sums = [
      `${"b".repeat(64)}  slipstream-0.1.13.tar.gz`,
      `${hash}  slipstream-0.1.13.apk`,
      "",
    ].join("\n");
    expect(checksumFor(sums, "slipstream-0.1.13.apk")).toBe(hash.toLowerCase());
    expect(checksumFor(`${hash} *slipstream-0.1.13.apk\r\n`, "slipstream-0.1.13.apk")).toBe(
      hash.toLowerCase(),
    );
  });

  it("finds nothing for a file not listed or a malformed line", () => {
    expect(checksumFor(`${hash}  slipstream-0.1.12.apk`, "slipstream-0.1.13.apk")).toBeUndefined();
    expect(checksumFor(`abc  slipstream-0.1.13.apk`, "slipstream-0.1.13.apk")).toBeUndefined();
  });
});

describe("apkFileName", () => {
  it("takes the last part of the URL", () => {
    expect(apkFileName(release.apkUrl)).toBe("slipstream-0.1.13.apk");
    expect(apkFileName("https://example.test/a/slipstream-0.2.0-rc.1.apk?x=1")).toBe(
      "slipstream-0.2.0-rc.1.apk",
    );
  });
});

const coded = (code: string, message = "reason") => Object.assign(new Error(message), { code });

describe("problems", () => {
  it("reads the native module's codes", () => {
    expect(problemFrom(coded("ERR_CHECKSUM"))).toEqual({ _tag: "Checksum" });
    expect(problemFrom(coded("ERR_INSTALL_CONFLICT"))).toEqual({ _tag: "Conflict" });
    expect(problemFrom(coded("ERR_INSTALL_CANCELLED"))).toEqual({ _tag: "Cancelled" });
    expect(problemFrom(coded("ERR_INSTALL_FAILED", "INSTALL_FAILED_INVALID_APK"))).toEqual({
      _tag: "Install",
      reason: "INSTALL_FAILED_INVALID_APK",
    });
    expect(problemFrom(coded("ERR_DOWNLOAD_HTTP"))).toEqual({ _tag: "Download" });
    expect(problemFrom(new Error("network"))).toEqual({ _tag: "Download" });
  });

  it("says what went wrong in words", () => {
    expect(problemText({ _tag: "Checksum" })).toMatch(/checksum/u);
    expect(problemText({ _tag: "Install", reason: "X" })).toBe(
      "Android could not install the update: X",
    );
  });
});

describe("progressText", () => {
  it("says percent when the size is known, else megabytes", () => {
    expect(progressText(50, 200)).toBe("Downloading… 25 %");
    expect(progressText(3 * 1024 ** 2, undefined)).toBe("Downloading… 3 MB");
  });
});

describe("dueForCheck", () => {
  it("checks first, then again only after a while", () => {
    expect(dueForCheck(undefined, 0)).toBe(true);
    expect(dueForCheck(1000, 1000 + RECHECK_MS - 1)).toBe(false);
    expect(dueForCheck(1000, 1000 + RECHECK_MS)).toBe(true);
  });
});
