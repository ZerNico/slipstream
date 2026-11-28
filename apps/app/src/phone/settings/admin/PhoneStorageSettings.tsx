import { storageWith, type StorageUsage } from "@slipstream/api";
import { storageParts, storageShare } from "@slipstream/domain";
import { formatters, m } from "@slipstream/i18n";
import { useQuery } from "@tanstack/react-query";
import { Text, View } from "react-native";
import { readProblem } from "../../../api/failure.ts";
import { AdminOnly, PageStatus } from "../../ui/PageStatus.tsx";
import { useApiQueries } from "../../../data/hooks.ts";
import { useTheme } from "../../../theme/theme.ts";
import { METER_EM, ROW_TWO_LINES_EM } from "./metrics.ts";
import { Group, Row, SettingsPage, SettingsSkeleton } from "./parts.tsx";
import { storageShape } from "./shapes.ts";

/**
 * The disk: recordings, pause-and-rewind and other files as parts of one bar, with the totals,
 * so bar, legend and heading add up (the web's meter).
 */
const Meter = ({ storage, title }: { readonly storage: StorageUsage; readonly title: string }) => {
  const { colors, em, fonts } = useTheme();
  const parts = storageParts(storage);
  const size = formatters().size;
  const segment = (bytes: number, color: string) => (
    <View
      style={{
        height: "100%",
        width: `${storageShare(bytes, storage.totalBytes) * 100}%`,
        backgroundColor: color,
      }}
    />
  );
  return (
    <View
      style={{
        height: METER_EM * em,
        justifyContent: "center",
        gap: 0.55 * em,
        paddingHorizontal: em,
      }}
    >
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 0.8 * em }}>
        <Text style={{ fontFamily: fonts.fUi, fontSize: 0.9 * em, color: colors.fg2 }}>
          {title}
        </Text>
        <Text style={{ fontFamily: fonts.fUiSemiBold, fontSize: 0.9 * em, color: colors.fg }}>
          {m.storage_used_of({ used: size(parts.used), total: size(storage.totalBytes) })}
        </Text>
      </View>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={m.storage_meter({
          usedBytes: storage.recordingsBytes,
          totalBytes: storage.totalBytes,
          bufferBytes: storage.bufferBytes,
        })}
        style={{
          flexDirection: "row",
          height: 0.5 * em,
          borderRadius: 0.25 * em,
          overflow: "hidden",
          backgroundColor: colors.tlTrack,
        }}
      >
        {segment(parts.recordings, colors.fg3)}
        {segment(parts.buffer, colors.brand)}
        {segment(parts.other, colors.borderStrong)}
      </View>
      <Text style={{ fontFamily: fonts.fUi, fontSize: 0.85 * em, color: colors.fg2 }}>
        {m.storage_summary({
          recordings: size(storage.recordingsBytes),
          free: size(storage.freeBytes),
        })}
      </Text>
    </View>
  );
};

/** A directory with its label, the path in small mono type under it. */
const Location = ({ label, path }: { readonly label: string; readonly path: string }) => {
  const { colors, em, fonts } = useTheme();
  return (
    <View
      style={{
        minHeight: ROW_TWO_LINES_EM * em,
        justifyContent: "center",
        paddingHorizontal: em,
        paddingVertical: 0.6 * em,
        gap: 0.15 * em,
      }}
    >
      <Text style={{ fontFamily: fonts.fUiSemiBold, fontSize: 0.98 * em, color: colors.fg }}>
        {label}
      </Text>
      <Text style={{ fontFamily: fonts.fMono, fontSize: 0.85 * em, color: colors.fg2 }}>
        {path}
      </Text>
    </View>
  );
};

/** The space the disk guard keeps free, as a row. */
const FloorRow = ({ bytes }: { readonly bytes: number }) => {
  const { colors, em, fonts } = useTheme();
  return (
    <Row
      title={m.storage_floor_label()}
      end={
        <Text style={{ fontFamily: fonts.fUi, fontSize: 0.92 * em, color: colors.fg2 }}>
          {formatters().size(bytes)}
        </Text>
      }
    />
  );
};

/**
 * Settings › Storage on a phone: where finished recordings live, and the cache (live TV buffers
 * and recordings while they run) with the space kept free on it.
 */
const StoragePage = () => {
  const title = m.settings_section_storage();
  const queries = useApiQueries();
  const system = useQuery(queries.system());
  if (system.isError) {
    return (
      <PageStatus
        heading={title}
        title={readProblem(system.error)}
        onRetry={() => void system.refetch()}
      />
    );
  }
  const all = system.data?.storage ?? [];
  const recordings = storageWith(all, "recordings");
  const cache = storageWith(all, "cache");
  const apart = cache !== undefined && cache.path !== recordings?.path;
  return (
    <SettingsPage title={title}>
      {system.isPending || recordings === undefined ? (
        <SettingsSkeleton groups={storageShape} />
      ) : (
        <>
          <Group>
            <Meter storage={recordings} title={m.storage_recordings_title()} />
            <Location label={m.storage_location_label()} path={recordings.path} />
            {apart ? null : <FloorRow bytes={recordings.freeSpaceFloorBytes} />}
          </Group>
          {apart ? (
            <Group>
              <Meter storage={cache} title={m.storage_cache_title()} />
              <Location label={m.storage_cache_location_label()} path={cache.path} />
              <FloorRow bytes={cache.freeSpaceFloorBytes} />
            </Group>
          ) : null}
        </>
      )}
    </SettingsPage>
  );
};

/** Settings › Storage, for admins. */
export const PhoneStorageSettings = () => (
  <AdminOnly heading={m.settings_section_storage()}>
    <StoragePage />
  </AdminOnly>
);
