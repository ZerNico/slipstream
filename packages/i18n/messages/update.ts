/**
 * Messages for updating the Android app to the release its server names: the prompt (an update
 * available or required), its progress and problems, and Settings' check. English is the source; German follows each key.
 */
import type { Formatters } from "../src/format.ts";
import { defineArea } from "./area.ts";

type F = Formatters;

/** The update area of the catalogue. */
export const update = defineArea({
  en: {
    update_title: "Update available",
    update_text: (p: { version: string; current: string }) =>
      `Your server runs Slipstream ${p.version}; this app is ${p.current}.`,
    update_required_title: "Update required",
    update_required_text: (p: { version: string; current: string }) =>
      `Your server runs Slipstream ${p.version} and no longer works with this app (${p.current}). Update the app to keep watching.`,
    update_manual_text: (p: { version: string }) =>
      `Install Slipstream ${p.version} from where you got this app.`,
    update_action: "Update",
    update_later: "Later",
    update_not_now: "Not now",
    update_cancel: "Cancel download",
    update_retry: "Try again",
    update_downloading: (p: { percent: number }, f: F) => `Downloading… ${f.number(p.percent)} %`,
    update_downloading_size: (p: { megabytes: number }, f: F) =>
      `Downloading… ${f.number(p.megabytes)} MB`,
    update_checking: "Getting the update…",
    update_permission_text:
      "Android needs your permission for Slipstream to install its update. Allow “Install unknown apps” for Slipstream, then come back.",
    update_permission_open: "Open settings",
    update_installing:
      "Android asks you to confirm the update. Slipstream restarts when it is done.",
    update_failed_download:
      "The update could not be downloaded. Check the connection and try again.",
    update_failed_checksum:
      "The downloaded update did not match its checksum, so it was deleted and not installed.",
    update_failed_no_checksum:
      "The release does not list a checksum for this update, so it was not downloaded.",
    update_failed_permission: "Slipstream may not install apps on this device yet.",
    update_failed_cancelled: "The update was not installed.",
    update_failed_conflict:
      "Android refused the update: it is signed differently from the installed app. Uninstall Slipstream, then install the update by hand.",
    update_failed_storage: "Not enough storage to install the update.",
    update_failed_install: (p: { reason: string }) =>
      `Android could not install the update: ${p.reason}`,
    update_failed_unavailable: "This app cannot update itself.",
    update_check: "Check for updates",
    update_check_running: "Asking the server…",
    update_app_version: (p: { version: string }) => `Version ${p.version}`,
    update_up_to_date: (p: { version: string }) =>
      `Slipstream ${p.version} is up to date with the server.`,
    update_app_newer: (p: { version: string; server: string }) =>
      `This app (${p.version}) is newer than the server (${p.server}). Update the server.`,
    update_check_failed: "Could not ask the server for updates.",
  },
  de: {
    update_title: "Update verfügbar",
    update_text: (p) =>
      `Auf deinem Server läuft Slipstream ${p.version}, diese App ist ${p.current}.`,
    update_required_title: "Update nötig",
    update_required_text: (p) =>
      `Auf deinem Server läuft Slipstream ${p.version}, der mit dieser App (${p.current}) nicht mehr funktioniert. Aktualisiere die App, um weiterzuschauen.`,
    update_manual_text: (p) =>
      `Installiere Slipstream ${p.version} von dort, wo du diese App herhast.`,
    update_action: "Aktualisieren",
    update_later: "Später",
    update_not_now: "Nicht jetzt",
    update_cancel: "Download abbrechen",
    update_retry: "Erneut versuchen",
    update_downloading: (p, f) => `Wird geladen… ${f.number(p.percent)} %`,
    update_downloading_size: (p, f) => `Wird geladen… ${f.number(p.megabytes)} MB`,
    update_checking: "Update wird abgerufen…",
    update_permission_text:
      "Android braucht deine Erlaubnis, damit Slipstream sein Update installieren darf. Erlaube „Unbekannte Apps installieren“ für Slipstream und komm dann zurück.",
    update_permission_open: "Einstellungen öffnen",
    update_installing:
      "Android fragt, ob du das Update installieren willst. Danach startet Slipstream neu.",
    update_failed_download:
      "Das Update konnte nicht geladen werden. Prüfe die Verbindung und versuche es erneut.",
    update_failed_checksum:
      "Das geladene Update passte nicht zu seiner Prüfsumme. Es wurde gelöscht und nicht installiert.",
    update_failed_no_checksum:
      "Das Release nennt keine Prüfsumme für dieses Update, darum wurde es nicht geladen.",
    update_failed_permission: "Slipstream darf auf diesem Gerät noch keine Apps installieren.",
    update_failed_cancelled: "Das Update wurde nicht installiert.",
    update_failed_conflict:
      "Android hat das Update abgelehnt: Es ist anders signiert als die installierte App. Deinstalliere Slipstream und installiere das Update dann von Hand.",
    update_failed_storage: "Nicht genug Speicher, um das Update zu installieren.",
    update_failed_install: (p) => `Android konnte das Update nicht installieren: ${p.reason}`,
    update_failed_unavailable: "Diese App kann sich nicht selbst aktualisieren.",
    update_check: "Nach Updates suchen",
    update_check_running: "Server wird gefragt…",
    update_app_version: (p) => `Version ${p.version}`,
    update_up_to_date: (p) => `Slipstream ${p.version} ist auf dem Stand des Servers.`,
    update_app_newer: (p) =>
      `Diese App (${p.version}) ist neuer als der Server (${p.server}). Aktualisiere den Server.`,
    update_check_failed: "Der Server konnte nicht nach Updates gefragt werden.",
  },
  samples: {
    update_text: { version: "0.1.13", current: "0.1.12" },
    update_required_text: { version: "0.2.0", current: "0.1.12" },
    update_manual_text: { version: "0.1.13" },
    update_downloading: { percent: 42 },
    update_downloading_size: { megabytes: 37 },
    update_failed_install: { reason: "INSTALL_FAILED_INVALID_APK" },
    update_app_version: { version: "0.1.12" },
    update_up_to_date: { version: "0.1.12" },
    update_app_newer: { version: "0.1.13", server: "0.1.12" },
  },
  sameInGerman: ["update_app_version"],
});
