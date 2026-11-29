import { useQuery } from "@tanstack/react-query";
import { storageWith, type StorageUsage } from "@slipstream/api";
import { useQueries } from "~/api/hooks.ts";
import { shapes, useKept } from "~/api/shape-cache.ts";
import { formatBytes } from "~/i18n/formats.ts";
import { m } from "@slipstream/i18n";
import { LoadingScope, Sk } from "~/ui/skeleton.tsx";
import { storageParts } from "@slipstream/domain";
import { ListPanel, ListRow, SettingsSection } from "./parts.tsx";
import { SectionProblem } from "./section-problem.tsx";

const GB = 1e9;

const placeholderStorage: StorageUsage = {
  role: "recordings",
  path: "/recordings",
  totalBytes: 2000 * GB,
  freeBytes: 1000 * GB,
  recordingsBytes: 900 * GB,
  bufferBytes: 100 * GB,
  freeSpaceFloorBytes: 50 * GB,
};

/**
 * The disk: recordings, pause-and-rewind and other files as parts of one bar, with the totals,
 * so bar, legend and heading add up.
 */
function Meter({ storage, title }: { storage: StorageUsage; title: string }) {
  const parts = storageParts(storage);
  const share = (bytes: number) =>
    `${Math.min(100, Math.max(0, (bytes / Math.max(1, storage.totalBytes)) * 100))}%`;
  return (
    <div className="grid gap-2">
      <div className="flex items-baseline justify-between gap-3 text-[13px]">
        <span className="text-fg-2">{title}</span>
        <b className="tabular-nums">
          <Sk>
            {m.storage_used_of({
              used: formatBytes(parts.used),
              total: formatBytes(storage.totalBytes),
            })}
          </Sk>
        </b>
      </div>
      <div
        className="sk-art flex h-2 overflow-hidden rounded-full bg-tl-track"
        role="img"
        aria-label={m.storage_meter({
          usedBytes: storage.recordingsBytes,
          totalBytes: storage.totalBytes,
          bufferBytes: storage.bufferBytes,
        })}
      >
        <span className="h-full bg-fg-3" style={{ width: share(parts.recordings) }} />
        <span className="h-full bg-brand" style={{ width: share(parts.buffer) }} />
        <span className="h-full bg-fg-4" style={{ width: share(parts.other) }} />
      </div>
      <p className="text-meta text-fg-2 tabular-nums">
        <Sk>
          {m.storage_summary({
            recordings: formatBytes(storage.recordingsBytes),
            free: formatBytes(storage.freeBytes),
          })}
        </Sk>
      </p>
    </div>
  );
}

/** A directory, as a path that may wrap anywhere. */
function Location({ path }: { path: string }) {
  return (
    <code className="font-mono text-[13px] text-fg-2 [overflow-wrap:anywhere]">
      <Sk>{path}</Sk>
    </code>
  );
}

/**
 * Settings › Storage: where finished recordings live, and the cache (live TV buffers and
 * recordings while they run) with the space kept free on it. A server that keeps both in one
 * place shows that place once.
 */
export function StorageSection() {
  const queries = useQueries();
  const system = useQuery(queries.system());
  const kept = useKept(shapes.system);

  if (system.isError) return <SectionProblem error={system.error} />;
  const all = (system.data ?? kept)?.storage ?? [placeholderStorage];
  const recordings = storageWith(all, "recordings") ?? placeholderStorage;
  const cache = storageWith(all, "cache");
  const apart = cache !== undefined && cache.path !== recordings.path;

  return (
    <LoadingScope loading={system.isPending}>
      <SettingsSection title={m.settings_section_storage()}>
        <div className="panel p-5">
          <Meter storage={recordings} title={m.storage_recordings_title()} />
        </div>
        <ListPanel>
          <ListRow title={m.storage_location_label()} end={<Location path={recordings.path} />} />
          {apart ? null : (
            <ListRow
              title={m.storage_floor_label()}
              end={
                <span className="text-[14px] text-fg-2 tabular-nums">
                  <Sk>{formatBytes(recordings.freeSpaceFloorBytes)}</Sk>
                </span>
              }
            />
          )}
        </ListPanel>
        {apart ? (
          <>
            <div className="panel grid gap-2 p-5">
              <Meter storage={cache} title={m.storage_cache_title()} />
              <p className="text-meta text-fg-3">{m.storage_cache_hint()}</p>
            </div>
            <ListPanel>
              <ListRow
                title={m.storage_cache_location_label()}
                end={<Location path={cache.path} />}
              />
              <ListRow
                title={m.storage_floor_label()}
                end={
                  <span className="text-[14px] text-fg-2 tabular-nums">
                    <Sk>{formatBytes(cache.freeSpaceFloorBytes)}</Sk>
                  </span>
                }
              />
            </ListPanel>
          </>
        ) : null}
      </SettingsSection>
    </LoadingScope>
  );
}
