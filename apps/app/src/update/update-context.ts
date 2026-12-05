import { createContext, useContext } from "react";

/** What Settings reads and does about updates. */
export interface AppUpdates {
  /** This app's version (`0.1.12`). */
  readonly version: string;
  /** Asks the server now; offers its release when newer, else says why not in a toast. */
  readonly check: () => void;
  /** A check asked from Settings is out. */
  readonly checking: boolean;
}

/** Filled by `UpdateProvider`. */
export const UpdatesContext = createContext<AppUpdates>({
  version: "",
  check: () => undefined,
  checking: false,
});

/** The app's version and a manual check, through the nearest `UpdateProvider`. */
export const useAppUpdates = (): AppUpdates => useContext(UpdatesContext);
