import { type RefObject, useState } from "react";
import { nameMaxLength } from "@slipstream/api";
import type { Device } from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import { useRenameDevice } from "~/api/mutations.ts";
import { Field } from "~/ui/controls.tsx";
import { Dialog } from "~/ui/dialog.tsx";
import { Button } from "~/ui/primitives/button.tsx";
import { Input } from "~/ui/primitives/input.tsx";
import { toast } from "~/ui/toast-manager.ts";

/** Renames a signed-in device: its name in a field, saved with Enter (as a channel's rename). */
export function DeviceRenameDialog({
  device,
  open,
  onOpenChange,
  returnFocus,
}: {
  device: Device;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const rename = useRenameDevice();
  const [name, setName] = useState(device.name);
  const trimmed = name.trim();
  const valid = trimmed !== "";
  const formId = `device-rename-${device.id}`;
  const inputId = `${formId}-name`;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      label={m.device_rename_named({ name: device.name })}
      showTitle
      size="sm"
      returnFocus={returnFocus}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {m.action_cancel()}
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={!valid}
            busy={rename.isPending}
          >
            {m.action_save()}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="p-5.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid) return;
          if (trimmed === device.name) {
            onOpenChange(false);
            return;
          }
          rename.mutate(
            { id: device.id, name: trimmed },
            {
              onSuccess: () => onOpenChange(false),
              onError: () => toast({ title: m.state_not_saved(), type: "error" }),
            },
          );
        }}
      >
        <Field label={m.field_name()} htmlFor={inputId}>
          <Input
            id={inputId}
            value={name}
            maxLength={nameMaxLength}
            autoFocus
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
      </form>
    </Dialog>
  );
}
