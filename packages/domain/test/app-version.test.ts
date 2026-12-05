import { describe, expect, it } from "vitest";
import { compareVersions, updateNeed } from "../src/app-version.ts";

describe("compareVersions", () => {
  it("compares numbers numerically, not as text", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBe(1);
    expect(compareVersions("0.1.12", "0.1.2")).toBe(1);
    expect(compareVersions("1.0.0", "0.99.99")).toBe(1);
    expect(compareVersions("0.1.11", "0.1.12")).toBe(-1);
    expect(compareVersions("0.1.12", "0.1.12")).toBe(0);
  });

  it("puts a prerelease before its release, in semver order", () => {
    expect(compareVersions("0.2.0-rc.1", "0.2.0")).toBe(-1);
    expect(compareVersions("0.2.0", "0.2.0-rc.1")).toBe(1);
    expect(compareVersions("0.2.0-rc.2", "0.2.0-rc.10")).toBe(-1);
    expect(compareVersions("0.2.0-beta.1", "0.2.0-rc.1")).toBe(-1);
    expect(compareVersions("0.2.0-rc", "0.2.0-rc.1")).toBe(-1);
    expect(compareVersions("0.2.0-1", "0.2.0-rc")).toBe(-1);
    expect(compareVersions("0.2.0-rc.1", "0.1.12")).toBe(1);
  });

  it("ignores a leading v and build metadata", () => {
    expect(compareVersions("v0.1.12", "0.1.12")).toBe(0);
    expect(compareVersions("0.1.12+abc", "0.1.12")).toBe(0);
  });

  it("reads nothing that is not a version", () => {
    expect(compareVersions("unknown", "0.1.12")).toBeUndefined();
    expect(compareVersions("0.1", "0.1.12")).toBeUndefined();
    expect(compareVersions("0.1.12", "")).toBeUndefined();
  });
});

describe("updateNeed", () => {
  const release = { version: "0.3.0", minimumVersion: "0.2.0" };

  it("requires an update below the oldest version the server serves", () => {
    expect(updateNeed("0.1.12", release)).toBe("Required");
    expect(updateNeed("0.2.0-rc.1", release)).toBe("Required");
  });

  it("offers one between that and the server's version", () => {
    expect(updateNeed("0.2.0", release)).toBe("Available");
    expect(updateNeed("0.2.9", release)).toBe("Available");
  });

  it("offers nothing at the server's version or past it", () => {
    expect(updateNeed("0.3.0", release)).toBe("Current");
    expect(updateNeed("0.4.0", release)).toBe("ClientNewer");
  });

  it("knows nothing when a version cannot be read", () => {
    expect(updateNeed("dev", release)).toBe("Unknown");
    expect(updateNeed("0.3.0", { version: "0.3.0", minimumVersion: "?" })).toBe("Unknown");
  });
});
