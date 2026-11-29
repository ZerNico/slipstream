import { type Device, DeviceId, UserId } from "@slipstream/domain";
import { DateTime } from "effect";
import { describe, expect, it } from "vitest";
import { devicesNewestFirst, mayRenameDevice } from "./devices.ts";

const device = (id: string, userId: string, created: number): Device => ({
  id: DeviceId.make(id),
  userId: UserId.make(userId),
  name: id,
  kind: "phone",
  createdAt: DateTime.makeUnsafe(created),
});

describe("devices", () => {
  it("lets the owner or an admin rename a device, nobody else", () => {
    const pixel = device("pixel", "alex", 0);
    expect(mayRenameDevice(pixel, { userId: "alex", role: "user" })).toBe(true);
    expect(mayRenameDevice(pixel, { userId: "kim", role: "admin" })).toBe(true);
    expect(mayRenameDevice(pixel, { userId: "kim", role: "user" })).toBe(false);
    expect(mayRenameDevice(pixel, undefined)).toBe(false);
  });

  it("lists the newest sign-in first", () => {
    const list = devicesNewestFirst([
      device("a", "u", 1),
      device("b", "u", 3),
      device("c", "u", 2),
    ]);
    expect(list.map((d) => d.id)).toEqual(["b", "c", "a"]);
  });
});
