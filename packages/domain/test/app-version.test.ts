import { describe, expect, it } from "vitest";
import { compareVersions, isAppUpdate } from "../src/app-version.ts";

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

describe("isAppUpdate", () => {
  it("offers the server's release only when the server is newer", () => {
    expect(isAppUpdate({ app: "0.1.12", server: "0.1.13" })).toBe(true);
    expect(isAppUpdate({ app: "0.1.12", server: "0.1.12" })).toBe(false);
    expect(isAppUpdate({ app: "0.1.13", server: "0.1.12" })).toBe(false);
    expect(isAppUpdate({ app: "0.2.0-rc.1", server: "0.2.0" })).toBe(true);
  });

  it("offers nothing when a version cannot be read", () => {
    expect(isAppUpdate({ app: "unknown", server: "0.1.13" })).toBe(false);
    expect(isAppUpdate({ app: "0.1.12", server: "unknown" })).toBe(false);
  });
});
