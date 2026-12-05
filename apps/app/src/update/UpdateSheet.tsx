import { m } from "@slipstream/i18n";
import { Text, View } from "react-native";
import { useTheme } from "../theme/theme.ts";
import { OptionRow } from "../ui/OptionRow.tsx";
import { Sheet, SheetTitle } from "../ui/Sheet.tsx";
import { problemText, progressText, type UpdateProblem } from "./release.ts";

/** How far updating has come. */
export type UpdatePhase =
  | { readonly _tag: "Offer" }
  | { readonly _tag: "Preparing" }
  | { readonly _tag: "Downloading"; readonly received: number; readonly total: number | undefined }
  | { readonly _tag: "Permission"; readonly path: string }
  | { readonly _tag: "Installing" }
  | { readonly _tag: "Failed"; readonly problem: UpdateProblem };

/** The download's bar: the brand colour over the track, as far as the download has come. */
const ProgressBar = ({ share }: { readonly share: number | undefined }) => {
  const { colors, em } = useTheme();
  return (
    <View
      style={{
        height: 0.35 * em,
        borderRadius: 0.35 * em,
        backgroundColor: colors.line,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          width: `${Math.round(Math.min(1, share ?? 0) * 100)}%`,
          height: "100%",
          backgroundColor: colors.brand,
        }}
      />
    </View>
  );
};

/**
 * The update prompt, a sheet on phones and TV alike: which release the server has and which
 * this app is (and, when `required`, that the app no longer works with the server until it is
 * updated), then Update and Later. While it updates, the sheet says how far it has come
 * (download progress, Android's permission, its confirmation) and, when something fails, what
 * went wrong with Try again. Later (or Back) closes it and cancels a running download. Where the
 * app cannot install the release itself (`canDownload` false), it says which version to install
 * and offers Close.
 */
export const UpdateSheet = ({
  version,
  current,
  required,
  canDownload,
  phase,
  onUpdate,
  onOpenSettings,
  onLater,
}: {
  readonly version: string;
  readonly current: string;
  readonly required: boolean;
  readonly canDownload: boolean;
  readonly phase: UpdatePhase;
  readonly onUpdate: () => void;
  readonly onOpenSettings: () => void;
  readonly onLater: () => void;
}) => {
  const { colors, em, fonts, isTV } = useTheme();
  const size = isTV ? 1.1 : 1;
  const line = (text: string, color: string = colors.fg2) => (
    <Text style={{ fontFamily: fonts.fUi, fontSize: 0.95 * size * em, color }}>{text}</Text>
  );
  const status = (() => {
    switch (phase._tag) {
      case "Offer":
        return null;
      case "Preparing":
        return line(m.update_checking());
      case "Downloading":
        return (
          <View style={{ gap: 0.4 * em }}>
            {line(progressText(phase.received, phase.total), colors.fg)}
            <ProgressBar
              share={phase.total === undefined ? undefined : phase.received / phase.total}
            />
          </View>
        );
      case "Permission":
        return line(m.update_permission_text(), colors.fg);
      case "Installing":
        return line(m.update_installing(), colors.fg);
      case "Failed":
        return line(problemText(phase.problem), colors.liveText);
    }
  })();
  const busy = phase._tag === "Preparing" || phase._tag === "Downloading";
  const title = required ? m.update_required_title() : m.update_title();
  if (!canDownload) {
    return (
      <Sheet label={title} onClose={onLater}>
        <View style={{ gap: 0.6 * em }}>
          <SheetTitle>{title}</SheetTitle>
          {line(
            required
              ? m.update_required_text({ version, current })
              : m.update_text({ version, current }),
          )}
          {line(m.update_manual_text({ version }), colors.fg)}
        </View>
        <View style={{ gap: 0.2 * em, marginTop: 0.6 * em }}>
          <OptionRow icon="check" title={m.action_close()} preferredFocus onPress={onLater} />
        </View>
      </Sheet>
    );
  }
  const putOff = busy ? m.update_cancel() : required ? m.update_not_now() : m.update_later();
  return (
    <Sheet label={title} onClose={onLater}>
      <View style={{ gap: 0.6 * em }}>
        <SheetTitle>{title}</SheetTitle>
        {line(
          required
            ? m.update_required_text({ version, current })
            : m.update_text({ version, current }),
        )}
        {status}
      </View>
      <View style={{ gap: 0.2 * em, marginTop: 0.6 * em }}>
        {phase._tag === "Offer" ? (
          <OptionRow icon="download" title={m.update_action()} preferredFocus onPress={onUpdate} />
        ) : null}
        {phase._tag === "Failed" ? (
          <OptionRow icon="download" title={m.update_retry()} preferredFocus onPress={onUpdate} />
        ) : null}
        {phase._tag === "Permission" ? (
          <OptionRow
            icon="settings"
            title={m.update_permission_open()}
            preferredFocus
            onPress={onOpenSettings}
          />
        ) : null}
        <OptionRow
          icon="clock"
          title={putOff}
          preferredFocus={busy || phase._tag === "Installing"}
          onPress={onLater}
        />
      </View>
    </Sheet>
  );
};
