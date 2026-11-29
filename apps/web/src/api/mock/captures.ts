import { HttpApiBuilder } from "effect/http-api";
import { SlipstreamApi } from "@slipstream/api";
import { notInMock } from "./context.ts";

/** The mock's `captures` group: the web reads no capture (it hears `CaptureChanged` only). */
export const capturesGroup = () =>
  HttpApiBuilder.group(SlipstreamApi, "captures", (handlers) =>
    handlers
      .handle("list", () => notInMock)
      .handle("get", () => notInMock)
      .handle("log", () => notInMock)
      .handle("stop", () => notInMock),
  );
