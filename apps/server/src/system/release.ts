/**
 * The client release that goes with this server (`GET /api/clients/release`): its own version,
 * the oldest client version its API serves, and the release's downloads. A client built for
 * another platform adds its download here.
 */
import { type ClientDownload, type ClientRelease, MINIMUM_CLIENT_VERSION } from "@slipstream/api";
import { DEFAULT_RELEASES_BASE_URL, type ServerSettings } from "../config.ts";

/** The release `version`'s downloads under the releases base URL, one per platform and format. */
const downloads = (base: string, version: string): ReadonlyArray<ClientDownload> => {
  const tag = `${base}/v${encodeURIComponent(version)}`;
  const checksumsUrl = `${tag}/SHA256SUMS.txt`;
  return [
    {
      platform: "android",
      format: "apk",
      url: `${tag}/slipstream-${encodeURIComponent(version)}.apk`,
      checksumsUrl,
    },
  ];
};

/** The client release for the server at `version`. */
export const clientRelease = (
  settings: Pick<ServerSettings, "releasesBaseUrl">,
  version: string,
): ClientRelease => ({
  version,
  minimumVersion: MINIMUM_CLIENT_VERSION,
  downloads: downloads(settings.releasesBaseUrl ?? DEFAULT_RELEASES_BASE_URL, version),
});
