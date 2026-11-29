import { type Device, epochMs, type Role } from "@slipstream/domain";

/** Who may rename a device, as the server decides: its owner, or an admin. */
export const mayRenameDevice = (
  device: Pick<Device, "userId">,
  account: { readonly userId: string; readonly role: Role } | undefined,
): boolean =>
  account !== undefined && (account.role === "admin" || device.userId === account.userId);

/** The devices in the order the web lists them: the newest sign-in first. */
export const devicesNewestFirst = (devices: readonly Device[]): readonly Device[] =>
  devices.toSorted((a, b) => epochMs(b.createdAt) - epochMs(a.createdAt));
