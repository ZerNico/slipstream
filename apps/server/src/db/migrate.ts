/**
 * Startup migrations: forward-only, applied automatically, and preceded by a
 * `VACUUM INTO` backup of the existing database whenever at least one migration is pending.
 *
 * The migrations up to 0.1.11 were squashed into one baseline. A database that ran all of them
 * (0.1.11) is switched over on start: after the backup, its migration log is replaced by the
 * baseline, whose schema is the same, and the migrations after it run as usual. An older
 * database is refused: it has to run 0.1.11 first.
 */
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SqliteClient } from "@effect/sql-sqlite-node";
import { migrate } from "drizzle-orm/effect-sqlite-node/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { DateTime, Effect } from "effect";
import type { EffectSQLiteNodeDatabase } from "drizzle-orm/effect-sqlite-node";

/** Where drizzle-kit writes migrations (`apps/server/drizzle`). */
export const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

const migrationsTable = "__drizzle_migrations";

/** The one migration that replaced the ones up to 0.1.11. */
export const BASELINE = "20261129114954_baseline";
/** The last migration before the baseline: a database that ran it is 0.1.11's. */
export const SQUASHED_LAST = "20261128183915_recording_file_timestamps";

/** Mode of the database, its WAL and SHM files and backups: read and write for the owner only. */
export const PRIVATE_FILE = 0o600;
/** Mode of the config and backup directories. */
export const PRIVATE_DIR = 0o700;

/** What startup migration did. */
export interface MigrationReport {
  /** Migration folder names applied on this start, oldest first. */
  readonly applied: ReadonlyArray<string>;
  /** The backup written before applying them; absent for a fresh database or nothing pending. */
  readonly backup: string | undefined;
}

const tableExists = (client: SqliteClient.SqliteClient, name: string) =>
  client
    .unsafe<{ readonly name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      [name],
    )
    .pipe(Effect.map((rows) => rows.length > 0));

const appliedMigrations = (client: SqliteClient.SqliteClient) =>
  Effect.gen(function* () {
    if (!(yield* tableExists(client, migrationsTable))) return new Set<string>();
    const rows = yield* client.unsafe<{ readonly name: string | null }>(
      `SELECT name FROM "${migrationsTable}"`,
    );
    return new Set(rows.flatMap((row) => (row.name === null ? [] : [row.name])));
  });

const hasData = (client: SqliteClient.SqliteClient) =>
  client
    .unsafe<{ readonly count: number }>(
      "SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .pipe(Effect.map((rows) => (rows[0]?.count ?? 0) > 0));

/** Recording files 0.1.11 still has to retime (it does so on start, one a minute). */
const unretimedFiles = (client: SqliteClient.SqliteClient) =>
  client
    .unsafe<{ readonly count: number }>(
      "SELECT count(*) AS count FROM recording_files WHERE retimed = 0",
    )
    .pipe(Effect.map((rows) => rows[0]?.count ?? 0));

/** `2026-11-21T13-38-15Z`: sortable and safe in file names on every platform. */
const fileStamp = (now: DateTime.Utc) =>
  DateTime.formatIso(now)
    .replace(/\.\d{3}Z$/, "Z")
    .replaceAll(":", "-");

/**
 * Applies pending migrations from `folder`. When the database already holds tables, it is first
 * copied to `backupDir/slipstream-<time>-before-<first pending migration>.db`.
 */
export const migrateWithBackup = Effect.fn("migrateWithBackup")(function* (
  db: EffectSQLiteNodeDatabase,
  client: SqliteClient.SqliteClient,
  options: { readonly backupDir: string; readonly folder?: string | undefined },
) {
  const folder = options.folder ?? migrationsFolder;
  const local = readMigrationFiles({ migrationsFolder: folder });
  const baseline = local.find((migration) => migration.name === BASELINE);
  const logged = yield* appliedMigrations(client);
  const squashed = baseline !== undefined && logged.has(SQUASHED_LAST) && !logged.has(BASELINE);
  if (baseline !== undefined && logged.size > 0 && !logged.has(BASELINE) && !squashed) {
    return yield* Effect.die(
      new Error(
        "This database is older than Slipstream 0.1.11. Start 0.1.11 on it once, then this version.",
      ),
    );
  }
  if (squashed && (yield* unretimedFiles(client)) > 0) {
    return yield* Effect.die(
      new Error(
        "Slipstream 0.1.11 has not finished moving the timestamps of this database's recording files. Run 0.1.11 until it has (a few minutes), then this version.",
      ),
    );
  }
  const done = squashed ? new Set([BASELINE]) : logged;
  const pending = local.flatMap((migration) =>
    migration.name !== undefined && !done.has(migration.name) ? [migration.name] : [],
  );
  const first = pending[0] ?? (squashed ? BASELINE : undefined);
  if (first === undefined) return { applied: [], backup: undefined } satisfies MigrationReport;

  let backup: string | undefined;
  if (yield* hasData(client)) {
    // Backups hold everything the database does: owner only.
    mkdirSync(options.backupDir, { recursive: true, mode: PRIVATE_DIR });
    chmodSync(options.backupDir, PRIVATE_DIR);
    backup = join(
      options.backupDir,
      `slipstream-${fileStamp(yield* DateTime.now)}-before-${first}.db`,
    );
    yield* client.unsafe("VACUUM INTO ?", [backup]).raw;
    chmodSync(backup, PRIVATE_FILE);
    yield* Effect.logInfo("Backed up the database before migrating").pipe(
      Effect.annotateLogs({ backup, pending: pending.join(", ") }),
    );
  }
  if (squashed && baseline !== undefined) {
    // The baseline's schema is the one the squashed migrations built: only the log changes.
    yield* client.withTransaction(
      Effect.gen(function* () {
        yield* client.unsafe(`DELETE FROM "${migrationsTable}"`).raw;
        yield* client.unsafe(
          `INSERT INTO "${migrationsTable}" (hash, created_at, name, applied_at) VALUES (?, ?, ?, ?)`,
          [baseline.hash, baseline.folderMillis, BASELINE, DateTime.formatIso(yield* DateTime.now)],
        ).raw;
      }),
    );
    yield* Effect.logInfo("Switched the database's migration log to the baseline");
  }
  yield* migrate(db, { migrationsFolder: folder, migrationsTable });
  yield* Effect.logInfo("Applied database migrations").pipe(
    Effect.annotateLogs({ applied: pending.join(", ") }),
  );
  return { applied: pending, backup } satisfies MigrationReport;
});
