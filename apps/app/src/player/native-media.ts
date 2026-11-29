import { requireNativeModule } from "expo";
import type { MediaCapabilities } from "@slipstream/domain";
import { capabilitiesFrom, type NativeMediaReport } from "./capabilities.ts";

/**
 * What this device can decode and pass through right now, for a new playback session: read
 * fresh each time, so the audio route in use (a receiver over HDMI, or not) is the current one.
 * Asks the app's own native probe (`modules/media-capabilities`); one that fails (or is missing)
 * falls back to `assumedCapabilities`.
 */
export const deviceCapabilities = (): MediaCapabilities => {
  try {
    const native = requireNativeModule<{ readonly probe: () => NativeMediaReport }>(
      "SlipstreamMediaCapabilities",
    );
    return capabilitiesFrom(native.probe());
  } catch {
    return capabilitiesFrom(undefined);
  }
};
