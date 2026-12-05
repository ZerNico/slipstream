import { m } from "@slipstream/i18n";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { useSession } from "../session/session-context.ts";
import { useToast } from "../ui/toast.ts";
import { distribution } from "./distribution.ts";
import { appVersion, nativeUpdater } from "./native-updater.ts";
import {
  apkFileName,
  checkResult,
  checksumFor,
  dueForCheck,
  fetchChecksums,
  fetchRelease,
  problemFrom,
  promptsByItself,
  type Release,
  type UpdateProblem,
} from "./release.ts";
import { type UpdatePhase, UpdateSheet } from "./UpdateSheet.tsx";
import { type AppUpdates, UpdatesContext } from "./update-context.ts";

/** The prompt on screen: which release, whether this app must update, and how far it has come. */
interface Prompt {
  readonly release: Release;
  readonly required: boolean;
  readonly phase: UpdatePhase;
}

/** Whether this build installs updates itself: a sideloaded APK with the updater module. */
const canSelfUpdate = distribution === "sideload" && nativeUpdater !== undefined;

/**
 * Keeps the app on its server's version. Once a server is chosen (before sign-in too, so an app
 * the server's API has outgrown still finds its way) and whenever the app comes back to the
 * foreground (at most every half hour), it asks the server which release goes with it.
 *
 * An app older than the oldest version the server serves is told it has to update, every time;
 * a newer release otherwise is offered once per start, and only where the app installs it itself.
 * Update downloads the APK, checks its SHA-256 against the release's checksums and hands it to
 * Android to install over this app. A store build, or a release without an APK, only says which
 * version to install. Development builds only check from Settings.
 */
export const UpdateProvider = ({ children }: { readonly children: ReactNode }) => {
  const session = useSession();
  const toast = useToast();
  const serverUrl = session.stored.server?.url;
  const [version] = useState(appVersion);
  const [prompt, setPrompt] = useState<Prompt | undefined>(undefined);
  const [checking, setChecking] = useState(false);
  const promptRef = useRef<Prompt | undefined>(undefined);
  useEffect(() => {
    promptRef.current = prompt;
  }, [prompt]);
  /** Versions Later was pressed for, until the next start (never a required one). */
  const dismissed = useRef(new Set<string>());
  /** Verified downloads by version, so a retry after a refused install skips the download. */
  const downloaded = useRef(new Map<string, string>());
  const lastCheck = useRef<number | undefined>(undefined);
  /** Bumped when the prompt closes, so a step still running for it changes nothing. */
  const generation = useRef(0);

  const check = useCallback(
    async (manual: boolean) => {
      if (serverUrl === undefined) return;
      lastCheck.current = Date.now();
      const release = await fetchRelease(serverUrl).catch(() => undefined);
      if (release === undefined) {
        if (manual) toast({ text: m.update_check_failed() });
        return;
      }
      const result = checkResult(release, version);
      switch (result._tag) {
        case "Update":
          if (promptRef.current !== undefined) return;
          if (!manual && !promptsByItself(result, canSelfUpdate, dismissed.current)) return;
          setPrompt({ release, required: result.required, phase: { _tag: "Offer" } });
          return;
        case "Current":
          if (manual) toast({ text: m.update_up_to_date({ version }) });
          return;
        case "AppNewer":
          if (manual) toast({ text: m.update_app_newer({ version, server: result.server }) });
          return;
        case "Unknown":
          if (manual) toast({ text: m.update_check_failed() });
          return;
      }
    },
    [serverUrl, version, toast],
  );

  // On start and on another server; development builds are installed by hand.
  useEffect(() => {
    if (__DEV__ || serverUrl === undefined) return;
    void check(false);
  }, [serverUrl, check]);

  // Back in the foreground: ask again now and then (a server may have been updated meanwhile).
  useEffect(() => {
    if (__DEV__) return;
    const subscription = AppState.addEventListener("change", (status) => {
      if (status === "active" && dueForCheck(lastCheck.current, Date.now())) void check(false);
    });
    return () => subscription.remove();
  }, [check]);

  /** Sets the phase of the prompt `token` belongs to, unless it closed since. */
  const phaseFor = useCallback(
    (token: number) => (phase: UpdatePhase) => {
      if (token !== generation.current) return;
      setPrompt((current) => (current === undefined ? current : { ...current, phase }));
    },
    [],
  );

  const install = useCallback(async (path: string, setPhase: (phase: UpdatePhase) => void) => {
    const native = nativeUpdater;
    if (native === undefined) return;
    if (!native.canInstallPackages()) {
      setPhase({ _tag: "Permission", path });
      return;
    }
    setPhase({ _tag: "Installing" });
    // Android restarts the app once it is installed; until then the phase stays.
    await native.install(path);
  }, []);

  const start = useCallback(
    async (release: Release) => {
      const token = generation.current;
      const setPhase = phaseFor(token);
      const fail = (problem: UpdateProblem) => setPhase({ _tag: "Failed", problem });
      const native = nativeUpdater;
      const apk = release.apk;
      if (native === undefined || !canSelfUpdate || apk === undefined) {
        fail({ _tag: "Unavailable" });
        return;
      }
      try {
        let path = downloaded.current.get(release.version);
        if (path === undefined) {
          if (apk.checksumsUrl === undefined) {
            fail({ _tag: "NoChecksum" });
            return;
          }
          setPhase({ _tag: "Preparing" });
          const sums = await fetchChecksums(apk.checksumsUrl).catch(() => undefined);
          if (sums === undefined) {
            fail({ _tag: "Download" });
            return;
          }
          const fileName = apkFileName(apk.url);
          const sha256 = checksumFor(sums, fileName);
          if (sha256 === undefined) {
            fail({ _tag: "NoChecksum" });
            return;
          }
          // Cancelled while the checksums were on their way.
          if (token !== generation.current) return;
          setPhase({ _tag: "Downloading", received: 0, total: undefined });
          const subscription = native.addListener("onDownloadProgress", (progress) =>
            setPhase({
              _tag: "Downloading",
              received: progress.received,
              total: progress.total ?? undefined,
            }),
          );
          try {
            path = await native.download(apk.url, sha256, fileName);
          } finally {
            subscription.remove();
          }
          downloaded.current.set(release.version, path);
        }
        await install(path, setPhase);
      } catch (error) {
        fail(problemFrom(error));
      }
    },
    [phaseFor, install],
  );

  // Back from Android's settings: install once the permission is there.
  const permissionPath = prompt?.phase._tag === "Permission" ? prompt.phase.path : undefined;
  useEffect(() => {
    if (permissionPath === undefined) return;
    const setPhase = phaseFor(generation.current);
    const subscription = AppState.addEventListener("change", (status) => {
      if (status !== "active" || nativeUpdater?.canInstallPackages() !== true) return;
      install(permissionPath, setPhase).catch((error: unknown) =>
        setPhase({ _tag: "Failed", problem: problemFrom(error) }),
      );
    });
    return () => subscription.remove();
  }, [permissionPath, phaseFor, install]);

  const later = useCallback(() => {
    const current = promptRef.current;
    if (current === undefined) return;
    if (current.phase._tag === "Preparing" || current.phase._tag === "Downloading") {
      nativeUpdater?.cancelDownload();
    }
    if (!current.required) dismissed.current.add(current.release.version);
    generation.current += 1;
    setPrompt(undefined);
  }, []);

  const openSettings = useCallback(() => {
    const setPhase = phaseFor(generation.current);
    nativeUpdater
      ?.openInstallPermissionSettings()
      .catch(() => setPhase({ _tag: "Failed", problem: { _tag: "Permission" } }));
  }, [phaseFor]);

  const value = useMemo<AppUpdates>(
    () => ({
      version,
      checking,
      check: () => {
        setChecking(true);
        void check(true).finally(() => setChecking(false));
      },
    }),
    [version, checking, check],
  );

  return (
    <UpdatesContext value={value}>
      {children}
      {prompt === undefined ? null : (
        <UpdateSheet
          version={prompt.release.version}
          current={version}
          required={prompt.required}
          canDownload={canSelfUpdate && prompt.release.apk !== undefined}
          phase={prompt.phase}
          onUpdate={() => void start(prompt.release)}
          onOpenSettings={openSettings}
          onLater={later}
        />
      )}
    </UpdatesContext>
  );
};
