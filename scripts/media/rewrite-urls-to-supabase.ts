// IMG-DB-REWRITEURLS-1222-1002 — rewrite Firebase-hosted media URLs in the
// production database to the already-copied Supabase Storage objects.
//
// Data updates only. No DDL, no migration, no Storage/Firebase deletion.
// Default mode is --dry-run. Execute only with --execute.
// Secret safety: env is loaded in-process only and values are never printed;
// Firebase token-bearing URLs are never printed.

import { config } from "dotenv";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { Pool } from "pg";
import { FIREBASE_HOST_PREFIX } from "./firebaseCopyHelpers";
import {
  buildRewriteMapping,
  planForwardRewrite,
  planRollbackRewrite,
  planSessionPlayerForward,
  type RewriteManifestLine,
  type RewriteMappingEntry,
} from "./rewriteUrlHelpers";

for (const p of [".env.local", "D:/GH-NEW2/.env.local"]) {
  if (existsSync(resolve(p))) config({ path: resolve(p), quiet: true });
}

const MANIFEST_PATH = "D:/gh-audits/mediamigr-1221/manifest.jsonl";
const BACKUP_DIR = "D:/gh-audits/mediamigr-1221";
const FIREBASE_LIKE = `${FIREBASE_HOST_PREFIX}%`;
const TARGET_ORDER = [
  "images.url",
  "avatars.firebase_url",
  "avatars.image_url",
  "profiles.avatar_url",
  "session_players.avatar_url",
] as const;

type TargetName = (typeof TARGET_ORDER)[number];

interface CliArgs {
  execute: boolean;
  rollbackFile: string | null;
  concurrency: number;
}

function parseArgs(argv: string[]): CliArgs {
  let execute = false;
  let rollbackFile: string | null = null;
  let concurrency = 4;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--execute") execute = true;
    else if (arg === "--dry-run") execute = false;
    else if (arg === "--rollback") {
      rollbackFile = argv[++i];
      if (!rollbackFile) throw new Error("--rollback requires a backup file");
    } else if (arg.startsWith("--rollback=")) {
      rollbackFile = arg.slice("--rollback=".length);
      if (!rollbackFile) throw new Error("--rollback requires a backup file");
    } else if (arg === "--concurrency") {
      concurrency = Number.parseInt(argv[++i], 10);
    } else if (arg.startsWith("--concurrency=")) {
      concurrency = Number.parseInt(arg.slice("--concurrency=".length), 10);
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  if (!Number.isFinite(concurrency) || concurrency <= 0) throw new Error("invalid --concurrency");
  if (concurrency > 6) concurrency = 6;
  return { execute, rollbackFile, concurrency };
}

function requireEnv(name: string, alts: string[] = []): string {
  for (const n of [name, ...alts]) {
    const v = process.env[n];
    if (v) return v;
  }
  throw new Error(`missing env var ${name}${alts.length ? ` (or ${alts.join("/")})` : ""}`);
}

function shortError(e: unknown): string {
  return String((e as Error)?.message ?? e).replace(/\s+/g, " ").slice(0, 160);
}

interface PlannedUpdate {
  target: TargetName;
  table: "images" | "avatars" | "profiles" | "session_players";
  column: "url" | "firebase_url" | "image_url" | "avatar_url";
  id?: string;
  gameId?: string;
  playerId?: string;
  objectPath: string;
  key: string;
  oldValue: string;
  newValue: string;
}

interface TargetCount {
  target: TargetName;
  rows: number;
  planned: number;
}

interface PlanResult {
  planned: PlannedUpdate[];
  counts: TargetCount[];
  sessionPairDuplicateGroups: number;
  sessionPairDuplicateExtraRows: number;
}

function targetOf(table: PlannedUpdate["table"], column: PlannedUpdate["column"]): TargetName {
  return `${table}.${column}` as TargetName;
}

async function proveSessionPlayerPairUnique(pool: Pool): Promise<{ groups: number; extraRows: number }> {
  const res = await pool.query<{ groups: number; extra_rows: number }>(
    `SELECT COUNT(*)::int AS groups, COALESCE(SUM(cnt-1),0)::int AS extra_rows
     FROM (
       SELECT game_id, player_id, COUNT(*) AS cnt
       FROM public.session_players
       GROUP BY game_id, player_id
       HAVING COUNT(*) > 1
     ) s`
  );
  const row = res.rows[0] ?? { groups: 0, extra_rows: 0 };
  return { groups: row.groups, extraRows: row.extra_rows };
}

async function collectPlannedUpdates(pool: Pool, mapping: ReadonlyMap<string, RewriteMappingEntry>): Promise<PlanResult> {
  const uniqueness = await proveSessionPlayerPairUnique(pool);
  if (uniqueness.groups > 0) {
    throw new Error(`session_players (game_id,player_id) is not unique: duplicate_groups=${uniqueness.groups}`);
  }

  const planned: PlannedUpdate[] = [];
  const counts: TargetCount[] = [];
  const missing: string[] = [];

  async function addIdRows(
    table: "images" | "avatars" | "profiles",
    column: "url" | "firebase_url" | "image_url" | "avatar_url",
    sql: string
  ): Promise<void> {
    const target = targetOf(table, column);
    const res = await pool.query<{ id: string; value: string }>(sql, [FIREBASE_LIKE]);
    let plannedCount = 0;
    for (const row of res.rows) {
      const plan = planForwardRewrite(row.value, mapping);
      if (plan.kind === "update") {
        planned.push({
          target,
          table,
          column,
          id: row.id,
          objectPath: plan.objectPath,
          key: plan.key,
          oldValue: row.value,
          newValue: plan.newUrl,
        });
        plannedCount += 1;
      } else if (plan.kind === "missing-mapping") {
        missing.push(`${target} id=${row.id} objectPath=${plan.objectPath}`);
      } else if (plan.kind === "invalid-firebase-url") {
        missing.push(`${target} id=${row.id} objectPath=(unparseable)`);
      }
    }
    counts.push({ target, rows: res.rows.length, planned: plannedCount });
  }

  await addIdRows(
    "images",
    "url",
    "SELECT id, url AS value FROM public.images WHERE url LIKE $1 ORDER BY id"
  );
  await addIdRows(
    "avatars",
    "firebase_url",
    "SELECT id, firebase_url AS value FROM public.avatars WHERE firebase_url LIKE $1 ORDER BY id"
  );
  await addIdRows(
    "avatars",
    "image_url",
    "SELECT id, image_url AS value FROM public.avatars WHERE image_url LIKE $1 ORDER BY id"
  );
  await addIdRows(
    "profiles",
    "avatar_url",
    "SELECT id, avatar_url AS value FROM public.profiles WHERE avatar_url LIKE $1 ORDER BY id"
  );

  const sessionTarget: TargetName = "session_players.avatar_url";
  const sessionRows = await pool.query<{ game_id: string; player_id: string; value: string }>(
    "SELECT game_id, player_id, avatar_url AS value FROM public.session_players WHERE avatar_url LIKE $1 ORDER BY game_id, player_id",
    [FIREBASE_LIKE]
  );
  let sessionPlanned = 0;
  for (const row of sessionRows.rows) {
    const plan = planSessionPlayerForward(
      { game_id: row.game_id, player_id: row.player_id, avatar_url: row.value },
      mapping
    );
    if (plan.kind === "update") {
      planned.push({
        target: sessionTarget,
        table: "session_players",
        column: "avatar_url",
        gameId: row.game_id,
        playerId: row.player_id,
        objectPath: plan.objectPath,
        key: plan.key,
        oldValue: row.value,
        newValue: plan.newUrl,
      });
      sessionPlanned += 1;
    } else if (plan.kind === "missing-mapping") {
      missing.push(`${sessionTarget} game_id=${row.game_id} player_id=${row.player_id} objectPath=${plan.objectPath}`);
    } else if (plan.kind === "invalid-firebase-url") {
      missing.push(`${sessionTarget} game_id=${row.game_id} player_id=${row.player_id} objectPath=(unparseable)`);
    }
  }
  counts.push({ target: sessionTarget, rows: sessionRows.rows.length, planned: sessionPlanned });

  if (missing.length > 0) {
    for (const item of missing.slice(0, 20)) console.error(`MAPPING_MISSING ${item}`);
    throw new Error(`firebase URL mapping missing for ${missing.length} row/column values`);
  }

  return {
    planned,
    counts,
    sessionPairDuplicateGroups: uniqueness.groups,
    sessionPairDuplicateExtraRows: uniqueness.extraRows,
  };
}

function loadManifest(path = MANIFEST_PATH): { lines: RewriteManifestLine[]; lineCount: number } {
  const raw = readFileSync(path, "utf8");
  const lines: RewriteManifestLine[] = [];
  let lineCount = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    lineCount += 1;
    lines.push(JSON.parse(line) as RewriteManifestLine);
  }
  return { lines, lineCount };
}

async function crossCheckStorageKeys(
  pool: Pool,
  mapping: ReadonlyMap<string, RewriteMappingEntry>
): Promise<{ keys: number; found: number; missing: number }> {
  const keys = [...new Set([...mapping.values()].map((v) => v.key))];
  const found = new Set<string>();
  for (let i = 0; i < keys.length; i += 500) {
    const part = keys.slice(i, i + 500);
    const res = await pool.query<{ name: string }>(
      "SELECT name FROM storage.objects WHERE bucket_id = 'event-images' AND name = ANY($1::text[])",
      [part]
    );
    for (const row of res.rows) found.add(row.name);
  }
  const missing = keys.filter((k) => !found.has(k));
  for (const key of missing.slice(0, 10)) console.error(`STORAGE_KEY_MISSING ${key}`);
  if (missing.length > 0) throw new Error(`storage object key missing for ${missing.length} manifest mappings`);
  return { keys: keys.length, found: found.size, missing: missing.length };
}

function printPlan(plan: PlanResult, storage: { keys: number; found: number; missing: number }, prefix: string): void {
  console.log(`${prefix}_SESSION_PAIR_UNIQUE duplicate_groups=${plan.sessionPairDuplicateGroups} duplicate_extra_rows=${plan.sessionPairDuplicateExtraRows}`);
  console.log(`${prefix}_STORAGE_KEYS keys=${storage.keys} found=${storage.found} missing=${storage.missing}`);
  for (const c of plan.counts) console.log(`${prefix}_COUNT ${c.target} rows=${c.rows} planned=${c.planned}`);
  console.log(`${prefix}_TOTAL_PLANNED ${plan.planned.length}`);
}

function backupPathNow(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${BACKUP_DIR}/backup-urls-${stamp}.jsonl`;
}

function backupLine(update: PlannedUpdate): string {
  if (update.table === "session_players") {
    return JSON.stringify({
      table: update.table,
      game_id: update.gameId,
      player_id: update.playerId,
      column: update.column,
      old_value: update.oldValue,
    });
  }
  return JSON.stringify({
    table: update.table,
    id: update.id,
    column: update.column,
    old_value: update.oldValue,
  });
}

function writeBackup(planned: PlannedUpdate[]): { path: string; lineCount: number } | null {
  if (planned.length === 0) return null;
  mkdirSync(BACKUP_DIR, { recursive: true });
  const path = backupPathNow();
  writeFileSync(path, planned.map(backupLine).join("\n") + "\n", "utf8");
  const reread = readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean).length;
  if (reread !== planned.length) {
    throw new Error(`backup verification failed: lines=${reread} planned=${planned.length}`);
  }
  return { path, lineCount: reread };
}

type ForwardOutcome = { update: PlannedUpdate; result: "updated" | "skipped" | "error"; message?: string };

async function applyForwardUpdateOnce(supabase: SupabaseClient, update: PlannedUpdate): Promise<ForwardOutcome> {
  try {
    if (update.table === "session_players") {
      const { data, error } = await supabase
        .from("session_players")
        .update({ avatar_url: update.newValue })
        .eq("game_id", update.gameId)
        .eq("player_id", update.playerId)
        .eq("avatar_url", update.oldValue)
        .select("game_id,player_id");
      if (error) return { update, result: "error", message: error.message };
      return { update, result: data && data.length > 0 ? "updated" : "skipped" };
    }

    const { data, error } = await supabase
      .from(update.table)
      .update({ [update.column]: update.newValue })
      .eq("id", update.id)
      .like(update.column, FIREBASE_LIKE)
      .select("id");
    if (error) return { update, result: "error", message: error.message };
    return { update, result: data && data.length > 0 ? "updated" : "skipped" };
  } catch (e) {
    return { update, result: "error", message: shortError(e) };
  }
}

async function applyForwardUpdate(supabase: SupabaseClient, update: PlannedUpdate): Promise<ForwardOutcome> {
  let last: ForwardOutcome | null = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    last = await applyForwardUpdateOnce(supabase, update);
    if (last.result !== "error") return last;
    if (!/fetch failed|network|timeout|socket|ECONNRESET|ETIMEDOUT/i.test(last.message ?? "")) return last;
    if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
  }
  return last as ForwardOutcome;
}

async function runConcurrent<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
  shouldStop: (results: R[]) => boolean
): Promise<R[]> {
  const results: R[] = [];
  let index = 0;
  let stopped = false;
  async function one(): Promise<void> {
    while (!stopped && index < items.length) {
      const item = items[index];
      index += 1;
      const result = await worker(item);
      results.push(result);
      if (shouldStop(results)) stopped = true;
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, one));
  return results;
}

function targetKey(update: PlannedUpdate): string {
  return update.table === "session_players" ? `${update.gameId}/${update.playerId}` : String(update.id);
}

async function executeForward(
  supabase: SupabaseClient,
  planned: PlannedUpdate[],
  concurrency: number
): Promise<{ updated: number; skipped: number; errors: number; stoppedEarly: boolean }> {
  let updated = 0;
  let skipped = 0;
  let errors = 0;
  let stoppedEarly = false;

  for (const target of TARGET_ORDER) {
    const rows = planned.filter((u) => u.target === target);
    if (rows.length === 0) {
      console.log(`EXECUTE_TARGET ${target} planned=0 updated=0 skipped=0 errors=0`);
      continue;
    }
    const maxErrors = Math.floor(rows.length * 0.01);
    const outcomes = await runConcurrent(
      rows,
      concurrency,
      (row) => applyForwardUpdate(supabase, row),
      (partial) => partial.filter((r) => r.result === "error").length > maxErrors
    );
    const targetUpdated = outcomes.filter((r) => r.result === "updated").length;
    const targetSkipped = outcomes.filter((r) => r.result === "skipped").length;
    const targetErrors = outcomes.filter((r) => r.result === "error").length;
    updated += targetUpdated;
    skipped += targetSkipped;
    errors += targetErrors;
    if (outcomes.length < rows.length) stoppedEarly = true;
    console.log(`EXECUTE_TARGET ${target} planned=${rows.length} attempted=${outcomes.length} updated=${targetUpdated} skipped=${targetSkipped} errors=${targetErrors} max_errors_before_stop=${maxErrors}`);
    for (const failure of outcomes.filter((r) => r.result === "error").slice(0, 10)) {
      console.log(`EXECUTE_ERROR_SAMPLE ${target} key=${targetKey(failure.update)} message=${shortError(failure.message)}`);
    }
    if (targetErrors > maxErrors) {
      stoppedEarly = true;
      console.log(`EXECUTE_STOPPED error threshold exceeded in ${target}`);
      break;
    }
  }

  return { updated, skipped, errors, stoppedEarly };
}

interface BackupRow {
  table?: unknown;
  id?: unknown;
  game_id?: unknown;
  player_id?: unknown;
  column?: unknown;
  old_value?: unknown;
}

interface RollbackItem {
  target: TargetName;
  table: PlannedUpdate["table"];
  column: PlannedUpdate["column"];
  id?: string;
  gameId?: string;
  playerId?: string;
  oldValue: string;
  newValue: string;
  currentValue: string | null;
}

function readBackupRows(file: string): BackupRow[] {
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as BackupRow);
}

async function currentValuesForBackup(pool: Pool, rows: BackupRow[]): Promise<Map<string, string>> {
  const current = new Map<string, string>();
  const groups = new Map<string, BackupRow[]>();
  for (const row of rows) {
    const key = `${String(row.table)}.${String(row.column)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)?.push(row);
  }

  for (const [target, group] of groups) {
    const [table, column] = target.split(".") as [PlannedUpdate["table"], PlannedUpdate["column"]];
    if (!TARGET_ORDER.includes(`${table}.${column}` as TargetName)) {
      throw new Error(`backup contains unauthorized target ${table}.${column}`);
    }
    if (table === "session_players") {
      const res = await pool.query<{ game_id: string; player_id: string; value: string | null }>(
        "SELECT game_id, player_id, avatar_url AS value FROM public.session_players"
      );
      for (const row of res.rows) current.set(`${table}.${column}.${row.game_id}.${row.player_id}`, row.value ?? "");
      continue;
    }

    const ids = group.map((r) => String(r.id)).filter(Boolean);
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      const res = await pool.query<{ id: string; value: string | null }>(
        `SELECT id, ${column} AS value FROM public.${table} WHERE id = ANY($1::uuid[])`,
        [part]
      );
      for (const row of res.rows) current.set(`${table}.${column}.${row.id}`, row.value ?? "");
    }
  }
  return current;
}

async function buildRollbackPlan(
  pool: Pool,
  backupFile: string,
  mapping: ReadonlyMap<string, RewriteMappingEntry>
): Promise<{ items: RollbackItem[]; restore: number; noop: number; conflicts: number; missingRows: number; backupLines: number }> {
  const backupRows = readBackupRows(backupFile);
  const current = await currentValuesForBackup(pool, backupRows);
  const items: RollbackItem[] = [];
  let restore = 0;
  let noop = 0;
  let conflicts = 0;
  let missingRows = 0;

  for (const row of backupRows) {
    const table = String(row.table) as PlannedUpdate["table"];
    const column = String(row.column) as PlannedUpdate["column"];
    const oldValue = String(row.old_value);
    const forward = planForwardRewrite(oldValue, mapping);
    if (forward.kind !== "update") throw new Error(`rollback backup row has no manifest mapping for table=${table} column=${column}`);
    const keyPart = table === "session_players" ? `${row.game_id}.${row.player_id}` : String(row.id);
    const currentValue = current.get(`${table}.${column}.${keyPart}`) ?? null;
    const base = {
      target: targetOf(table, column),
      table,
      column,
      id: typeof row.id === "string" ? row.id : undefined,
      gameId: typeof row.game_id === "string" ? row.game_id : undefined,
      playerId: typeof row.player_id === "string" ? row.player_id : undefined,
      oldValue,
      newValue: forward.newUrl,
      currentValue,
    };
    if (currentValue === null) {
      missingRows += 1;
    } else {
      const rollback = planRollbackRewrite(currentValue, oldValue, forward.newUrl);
      if (rollback.kind === "restore") restore += 1;
      else if (rollback.kind === "noop") noop += 1;
      else conflicts += 1;
    }
    items.push(base);
  }
  return { items, restore, noop, conflicts, missingRows, backupLines: backupRows.length };
}

async function applyRollbackUpdate(supabase: SupabaseClient, item: RollbackItem): Promise<ForwardOutcome> {
  const update: PlannedUpdate = {
    target: item.target,
    table: item.table,
    column: item.column,
    id: item.id,
    gameId: item.gameId,
    playerId: item.playerId,
    objectPath: "",
    key: "",
    oldValue: item.newValue,
    newValue: item.oldValue,
  };
  try {
    if (item.table === "session_players") {
      const { data, error } = await supabase
        .from("session_players")
        .update({ avatar_url: item.oldValue })
        .eq("game_id", item.gameId)
        .eq("player_id", item.playerId)
        .eq("avatar_url", item.newValue)
        .select("game_id,player_id");
      if (error) return { update, result: "error", message: error.message };
      return { update, result: data && data.length > 0 ? "updated" : "skipped" };
    }
    const { data, error } = await supabase
      .from(item.table)
      .update({ [item.column]: item.oldValue })
      .eq("id", item.id)
      .eq(item.column, item.newValue)
      .select("id");
    if (error) return { update, result: "error", message: error.message };
    return { update, result: data && data.length > 0 ? "updated" : "skipped" };
  } catch (e) {
    return { update, result: "error", message: shortError(e) };
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const mode = args.execute ? "EXECUTE" : "DRY-RUN";
  console.log(`mode=${mode} rollback=${args.rollbackFile ? "yes" : "no"} concurrency=${args.concurrency}`);

  const dbConnection = requireEnv("SUPABASE_DB_CONNECTION");
  const supabaseUrl = requireEnv("SUPABASE_URL", ["NEXT_PUBLIC_SUPABASE_URL"]);
  const secretKey = requireEnv("SUPABASE_SECRET_KEY_PROD", ["SUPABASE_SERVICE_ROLE_KEY"]);

  const pool = new Pool({ connectionString: dbConnection, ssl: { rejectUnauthorized: false }, max: 2 });
  const supabase = createClient(supabaseUrl, secretKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    const manifest = loadManifest();
    const mapping = buildRewriteMapping(manifest.lines);
    console.log(`MANIFEST_LINES ${manifest.lineCount}`);
    console.log(`MANIFEST_MAPPINGS ${mapping.size}`);
    const storage = await crossCheckStorageKeys(pool, mapping);

    if (args.rollbackFile) {
      const rollback = await buildRollbackPlan(pool, args.rollbackFile, mapping);
      console.log(`ROLLBACK_BACKUP_FILE ${args.rollbackFile}`);
      console.log(`ROLLBACK_BACKUP_LINES ${rollback.backupLines}`);
      console.log(`ROLLBACK_PLAN restore=${rollback.restore} noop=${rollback.noop} conflicts=${rollback.conflicts} missing_rows=${rollback.missingRows}`);
      for (const item of rollback.items.filter((x) => x.currentValue === x.newValue).slice(0, 10)) {
        const key = item.table === "session_players" ? `${item.gameId}/${item.playerId}` : String(item.id);
        console.log(`ROLLBACK_PLANNED ${item.target} key=${key}`);
      }
      if (rollback.conflicts > 0 || rollback.missingRows > 0) {
        throw new Error("rollback plan has conflicts or missing rows; no writes performed");
      }
      if (!args.execute) {
        console.log("ROLLBACK_DRY_RUN_NO_WRITES");
        return;
      }
      const items = rollback.items.filter((x) => x.currentValue === x.newValue);
      const outcomes = await runConcurrent(
        items,
        args.concurrency,
        (item) => applyRollbackUpdate(supabase, item),
        (partial) => partial.filter((r) => r.result === "error").length > Math.floor(Math.max(1, items.length) * 0.01)
      );
      const updated = outcomes.filter((r) => r.result === "updated").length;
      const skipped = outcomes.filter((r) => r.result === "skipped").length;
      const errors = outcomes.filter((r) => r.result === "error").length;
      console.log(`ROLLBACK_EXECUTE_TOTAL planned=${items.length} attempted=${outcomes.length} updated=${updated} skipped=${skipped} errors=${errors}`);
      if (errors > 0) throw new Error(`rollback update errors=${errors}`);
      return;
    }

    const plan = await collectPlannedUpdates(pool, mapping);
    printPlan(plan, storage, args.execute ? "EXECUTE_PLAN" : "DRY");
    if (!args.execute) {
      console.log("DRY_RUN_NO_WRITES");
      return;
    }

    if (plan.planned.length === 0) {
      console.log("BACKUP_NONE planned=0");
      console.log("EXECUTE_TOTAL planned=0 attempted=0 updated=0 skipped=0 errors=0 stopped_early=false");
      return;
    }

    const backup = writeBackup(plan.planned);
    if (!backup) throw new Error("backup was not created for a non-zero plan");
    console.log(`BACKUP_FILE ${backup.path}`);
    console.log(`BACKUP_LINE_COUNT ${backup.lineCount} planned=${plan.planned.length}`);

    const result = await executeForward(supabase, plan.planned, args.concurrency);
    console.log(`EXECUTE_TOTAL planned=${plan.planned.length} updated=${result.updated} skipped=${result.skipped} errors=${result.errors} stopped_early=${result.stoppedEarly}`);
    if (result.errors > 0 || result.stoppedEarly) {
      throw new Error(`execute did not complete cleanly: errors=${result.errors} stopped_early=${result.stoppedEarly}`);
    }
  } finally {
    await pool.end().catch(() => undefined);
  }
}

main().catch((e) => {
  console.error(`REWRITE_ERROR ${shortError(e)}`);
  process.exit(1);
});
