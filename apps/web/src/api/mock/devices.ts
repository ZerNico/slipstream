import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { CurrentUser, Forbidden, SlipstreamApi } from "@slipstream/api";
import type { DeviceId } from "@slipstream/domain";
import { type MockContext, notFound } from "./context.ts";

/**
 * The mock's `devices` group: signed-in devices, renaming and revoking them. Like the server,
 * admins see and change everyone's devices, everyone else only their own.
 * The shared state is in context.ts.
 */
export const devicesGroup = (ctx: MockContext) => {
  const { data } = ctx;
  const ownedDevice = (id: DeviceId) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const device = data.devices.find((d) => d.id === id);
      if (device === undefined) return yield* notFound("device", id);
      if (device.userId !== user.id && user.role !== "admin") return yield* new Forbidden();
      return device;
    });
  return HttpApiBuilder.group(SlipstreamApi, "devices", (handlers) =>
    handlers
      .handle("list", () =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          return data.devices.filter(
            (d) => d.revokedAt === undefined && (user.role === "admin" || d.userId === user.id),
          );
        }),
      )
      .handle("rename", ({ params, payload }) =>
        Effect.gen(function* () {
          const device = yield* ownedDevice(params.deviceId);
          const renamed = { ...device, name: payload.name };
          data.devices = data.devices.map((d) => (d.id === device.id ? renamed : d));
          return renamed;
        }),
      )
      .handle("revoke", ({ params }) =>
        Effect.gen(function* () {
          yield* ownedDevice(params.deviceId);
          data.devices = data.devices.filter((d) => d.id !== params.deviceId);
        }),
      ),
  );
};
