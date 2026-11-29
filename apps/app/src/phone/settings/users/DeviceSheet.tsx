import { nameMaxLength } from "@slipstream/api";
import type { Device } from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import { useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { View } from "react-native";
import { queryKeys } from "../../../api/keys.ts";
import { apiActions } from "../../../api/queries.ts";
import { useSession } from "../../../session/session-context.ts";
import { useTheme } from "../../../theme/theme.ts";
import { FocusButton } from "../../../ui/FocusButton.tsx";
import { Sheet, SheetTitle } from "../../../ui/Sheet.tsx";
import { TextField } from "../../../ui/TextField.tsx";
import { useToast } from "../../../ui/toast.ts";

/**
 * Renames a signed-in device: its name in a field, saved with Save or the keyboard's Done (as
 * the web's rename dialog). The device list follows at once.
 */
export const DeviceSheet = ({
  device,
  onClose,
}: {
  readonly device: Device;
  readonly onClose: () => void;
}) => {
  const { em } = useTheme();
  const { runAction } = useSession();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(device.name);
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();
  const save = () => {
    if (trimmed === "" || busy) return;
    if (trimmed === device.name) {
      onClose();
      return;
    }
    setBusy(true);
    runAction(apiActions.renameDevice(device.id, trimmed))
      .then((renamed) => {
        queryClient.setQueryData<readonly Device[]>(queryKeys.devices, (list) =>
          list?.map((item) => (item.id === renamed.id ? renamed : item)),
        );
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        onClose();
        return queryClient.invalidateQueries({ queryKey: queryKeys.devices });
      })
      .catch(() => {
        toast({ text: m.state_not_saved() });
        setBusy(false);
      });
  };
  return (
    <Sheet label={m.device_rename_named({ name: device.name })} onClose={onClose}>
      <SheetTitle>{m.device_rename_named({ name: device.name })}</SheetTitle>
      <TextField
        label={m.field_name()}
        value={name}
        onChangeText={(text) => setName(text.slice(0, nameMaxLength))}
        autoCapitalize="sentences"
        returnKeyType="done"
        onSubmitEditing={save}
        autoFocus
        selectTextOnFocus
        inSheet
        invalid={trimmed === ""}
      />
      <View
        style={{
          flexDirection: "row",
          justifyContent: "flex-end",
          gap: 0.6 * em,
          paddingTop: 0.4 * em,
        }}
      >
        <FocusButton label={m.action_cancel()} variant="ghost" onPress={onClose} />
        <FocusButton
          label={m.action_save()}
          variant="primary"
          disabled={busy || trimmed === ""}
          onPress={save}
        />
      </View>
    </Sheet>
  );
};
