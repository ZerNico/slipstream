import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";

/** A progress event of a download: bytes so far, and the size when the server said it. */
export interface DownloadProgress {
  readonly received: number;
  readonly total: number | null;
}

/** The app's own updater (`modules/app-updater`); see AppUpdaterModule.kt. */
export interface NativeUpdater {
  readonly versionName: () => string;
  readonly canInstallPackages: () => boolean;
  readonly openInstallPermissionSettings: () => Promise<void>;
  /** Downloads and verifies the APK; resolves with its path. Rejects with a coded error. */
  readonly download: (url: string, sha256: string, fileName: string) => Promise<string>;
  readonly cancelDownload: () => void;
  /** Installs a downloaded APK; settles with Android's answer (`installed`, or a coded error). */
  readonly install: (path: string) => Promise<string>;
  readonly addListener: (
    event: "onDownloadProgress",
    listener: (progress: DownloadProgress) => void,
  ) => { readonly remove: () => void };
}

/** The updater, or undefined where the native module is missing (a build without it). */
export const nativeUpdater: NativeUpdater | undefined =
  requireOptionalNativeModule<NativeUpdater>("SlipstreamAppUpdater") ?? undefined;

/** This app's version: the installed package's, else app.json's. */
export const appVersion = (): string => {
  try {
    const installed = nativeUpdater?.versionName();
    if (installed !== undefined && installed !== "") return installed;
  } catch {
    // Fall through to the version the bundle was built with.
  }
  return Constants.expoConfig?.version ?? "";
};
