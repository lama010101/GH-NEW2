// EDQ-REPAIR-CLEAREDTEXT-1226-1013
// Constrained title/description repair CLI. Runs under `npx tsx`, binds
// SUPABASE_DB_CONNECTION in-process exactly like review-cli.ts, prints ONLY
// JSON on stdout — diagnostics go to stderr, secrets never print.
//
//   npx tsx scripts/factcheck/text-repair-cli.ts list
//   npx tsx scripts/factcheck/text-repair-cli.ts validate --file <proposals.jsonl>
//   npx tsx scripts/factcheck/text-repair-cli.ts apply --file <proposals.jsonl> --ids <ids.txt> [--commit]

import dotenv from "dotenv";
import { createHash } from "crypto";
import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { Pool, type PoolClient } from "pg";
import {
  TEXT_REPAIR_APPLIED_BY,
  TEXT_REPAIR_RUN_ID,
  applyTextRepairProposal,
  buildTextRepairLogEntry,
  isPureCharacterCorruptionFix,
  isTextRepairScopeRow,
  parseTextRepairProposal,
  quoteFoundInFetchedText,
  validateTextRepairProposal,
  type StoredTextRepairEvent,
  type TextRepairProposal,
} from "../../src/core/textRepair";

const ENV_CANDIDATES = [".env.local", "D:/GH-NEW2/.env.local"];
for (const p of ENV_CANDIDATES) {
  if (existsSync(resolve(p))) dotenv.config({ path: resolve(p), quiet: true });
  if (process.env.SUPABASE_DB_CONNECTION) break;
}
const CONN = process.env.SUPABASE_DB_CONNECTION;
if (!CONN) {
  console.error("SUPABASE_DB_CONNECTION not bound");
  process.exit(1);
}
const pool = new Pool({ connectionString: CONN, ssl: { rejectUnauthorized: false } });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENSITIVE_NAME_RE = /KEY|SECRET|TOKEN|PASSWORD|CONNECTION|PRIVATE/i;
const SECRET_VALUE_RES: readonly RegExp[] = [
  new RegExp("-{5}BEGIN[\s\S]*?-{5}", "g"),
  new RegExp("eyJ[A-Za-z0-9_-]{10,}", "g"),
  new RegExp("sk-or-[A-Za-z0-9-]+", "g"),
  new RegExp("AIza[0-9A-Za-z_-]{20,}", "g"),
  new RegExp("Bearer\s+\S+", "g"),
  new RegExp("token" + "=[^&\s]+", "gi"),
  new RegExp("postgres(ql)?" + "://" + "\S+", "gi"),
];

type Queryable = {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, any>[]; rowCount?: number | null }>;
};

function q(client: PoolClient | Pool): Queryable {
  return client as unknown as Queryable;
}

function redactText(input: string): string {
  let out = input;
  for (const [name, value] of Object.entries(process.env)) {
    if (!SENSITIVE_NAME_RE.test(name) || typeof value !== "string" || value.length < 8) continue;
    out = out.split(value).join("[redacted]");
  }
  for (const pattern of SECRET_VALUE_RES) out = out.replace(pattern, "[redacted]");
  return out;
}

function writeJson(value: unknown): void {
  process.stdout.write(redactText(JSON.stringify(value)) + "\n");
}

function shortError(e: unknown): string {
  const first = e instanceof Error ? e.message.split("\n")[0] : "error";
  return redactText(first.slice(0, 180));
}

function parseArgs(argv: string[]): { cmd: string; flags: Map<string, string> } {
  const flags = new Map<string, string>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 2) flags.set(a.slice(2, eq), a.slice(eq + 1));
      else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) flags.set(a.slice(2), argv[++i]);
      else flags.set(a.slice(2), "true");
    } else positional.push(a);
  }
  return { cmd: positional[0] ?? "", flags };
}

function hasCommit(flags: Map<string, string>): boolean {
  return flags.get("commit") === "true";
}

function eventFromRow(row: Record<string, any>): StoredTextRepairEvent {
  return {
    id: String(row.id ?? row.event_id),
    title: String(row.title ?? ""),
    description: row.description == null ? null : String(row.description),
    event_year: Number(row.event_year),
    status: String(row.status ?? ""),
    retired_at: row.retired_at == null ? null : String(row.retired_at),
    reliability: Number(row.reliability),
  };
}

function eventSourceHash(fields: { title: unknown; description: unknown; category: unknown; theme: unknown }): string {
  const joined = [fields.title, fields.description, fields.category, fields.theme]
    .map((v) => (v == null ? "" : String(v)))
    .join("\u241f");
  return createHash("sha256").update(joined, "utf8").digest("hex");
}

async function countTranslationsBecameStale(
  client: PoolClient,
  eventId: string,
  beforeRow: Record<string, any>,
  after: { title: string; description: string | null },
): Promise<number> {
  const oldHash = eventSourceHash(beforeRow);
  const newHash = eventSourceHash({
    title: after.title,
    description: after.description,
    category: beforeRow.category,
    theme: beforeRow.theme,
  });
  if (oldHash === newHash) return 0;
  const res = await q(client).query(
    "select count(*)::int as n from public.event_translations where event_id=$1 and source_hash=$2 and source_hash<>$3",
    [eventId, oldHash, newHash]
  );
  return Number(res.rows[0]?.n ?? 0);
}

function parseProposalFile(file: string): { proposals: TextRepairProposal[]; errors: string[] } {
  const text = readFileSync(resolve(file), "utf8");
  const trimmed = text.trim();
  const raws: unknown[] = [];
  const errors: string[] = [];
  if (trimmed === "") return { proposals: [], errors: ["input file is empty"] };
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) errors.push("input JSON is not an array");
      else raws.push(...parsed);
    } catch {
      errors.push("input file is not valid JSON");
    }
  } else {
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
    for (let i = 0; i < lines.length; i++) {
      try {
        raws.push(JSON.parse(lines[i]));
      } catch {
        errors.push(`line ${i + 1}: invalid JSON`);
      }
    }
  }
  const proposals: TextRepairProposal[] = [];
  for (let i = 0; i < raws.length; i++) {
    const parsed = parseTextRepairProposal(raws[i], i);
    if (parsed.ok) proposals.push(parsed.proposal);
    else errors.push(...parsed.errors);
  }
  return { proposals, errors };
}

function readIdsFile(file: string): { ids: string[]; errors: string[] } {
  const errors: string[] = [];
  const ids = readFileSync(resolve(file), "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  for (const id of ids) {
    if (!UUID_RE.test(id)) errors.push(`ids file contains non-uuid: ${id.slice(0, 12)}`);
  }
  return { ids, errors };
}

const SCOPE_SELECT = `
  select e.id, e.title, e.description, e.event_year, e.status, e.retired_at,
         e.category, e.theme, er.reliability
    from public.events e
    join public.event_reliability er on er.event_id = e.id
   where e.status = 'validated'
     and e.retired_at is null
     and er.reliability >= 95`;

async function cmdList(): Promise<void> {
  const res = await q(pool).query(`${SCOPE_SELECT} order by e.event_year desc, e.id`);
  writeJson({
    count: res.rows.length,
    events: res.rows.map((row) => ({
      id: row.id,
      title: row.title,
      description: row.description,
      event_year: row.event_year,
      reliability: row.reliability,
    })),
  });
}

async function loadScopedEvent(client: PoolClient | Pool, eventId: string, lock: boolean): Promise<Record<string, any> | null> {
  const res = await q(client).query(
    `${SCOPE_SELECT} and e.id = $1 ${lock ? "for update of e" : ""}`,
    [eventId]
  );
  return res.rows[0] ?? null;
}

async function fetchUrlText(url: string): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: { "user-agent": "GH-NEW2-text-repair-validator/1.0" },
    });
    if (!response.ok) throw new Error(`http_${response.status}`);
    return await response.text();
  } catch (e) {
    if (e instanceof Error && /^http_\d+$/.test(e.message)) throw e;
    throw new Error("fetch_failed");
  } finally {
    clearTimeout(timeout);
  }
}

async function verifyProposalSources(proposal: TextRepairProposal): Promise<string[]> {
  const errors: string[] = [];
  const cache = new Map<string, Promise<string>>();
  const fetchCached = (url: string): Promise<string> => {
    const existing = cache.get(url);
    if (existing) return existing;
    const pending = fetchUrlText(url);
    cache.set(url, pending);
    return pending;
  };
  for (let i = 0; i < proposal.edits.length; i++) {
    const edit = proposal.edits[i];
    if (isPureCharacterCorruptionFix(edit.find, edit.replace)) continue;
    for (let j = 0; j < edit.sources.length; j++) {
      const source = edit.sources[j];
      try {
        const text = await fetchCached(source.url);
        if (!quoteFoundInFetchedText(text, source.quote)) {
          errors.push(`edit[${i}].sources[${j}]: quote not found verbatim after refetch`);
        }
      } catch (e) {
        const msg = e instanceof Error && /^http_\d+$/.test(e.message) ? e.message : "fetch_failed";
        errors.push(`edit[${i}].sources[${j}]: source refetch failed (${msg})`);
      }
    }
  }
  return errors;
}

type ValidationResult = {
  event_id: string;
  ok: boolean;
  errors: string[];
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
};

function publicBefore(row: Record<string, any>): Record<string, unknown> {
  return {
    title: row.title ?? null,
    description: row.description ?? null,
    event_year: row.event_year ?? null,
    status: row.status ?? null,
    retired_at: row.retired_at ?? null,
  };
}

async function validateProposalAgainstDb(proposal: TextRepairProposal, verifySources: boolean): Promise<ValidationResult> {
  const row = await loadScopedEvent(pool, proposal.event_id, false);
  if (!row) return { event_id: proposal.event_id, ok: false, errors: ["event is missing or outside the cleared-event scope"] };
  const stored = eventFromRow(row);
  if (!isTextRepairScopeRow(stored)) return { event_id: proposal.event_id, ok: false, errors: ["event is outside the cleared-event scope"] };
  const errors = validateTextRepairProposal(proposal, stored);
  if (verifySources && errors.length === 0) errors.push(...await verifyProposalSources(proposal));
  if (errors.length > 0) return { event_id: proposal.event_id, ok: false, errors };
  const after = applyTextRepairProposal(stored, proposal);
  return {
    event_id: proposal.event_id,
    ok: true,
    errors: [],
    before: publicBefore(row),
    after: { ...after, status: row.status ?? null, retired_at: row.retired_at ?? null },
  };
}

async function cmdValidate(file: string): Promise<void> {
  const parsed = parseProposalFile(file);
  const results: ValidationResult[] = [];
  for (const proposal of parsed.proposals) {
    try {
      results.push(await validateProposalAgainstDb(proposal, true));
    } catch (e) {
      results.push({ event_id: proposal.event_id, ok: false, errors: [shortError(e)] });
    }
  }
  const errors = [...parsed.errors];
  const invalid = results.filter((result) => !result.ok).length;
  writeJson({
    file,
    proposals: parsed.proposals.length,
    valid: results.length - invalid,
    invalid,
    parse_errors: errors,
    results,
  });
  if (errors.length > 0 || invalid > 0 || parsed.proposals.length === 0) process.exitCode = 1;
}

async function applyOneCommitted(proposal: TextRepairProposal): Promise<Record<string, unknown>> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const row = await loadScopedEvent(client, proposal.event_id, true);
    if (!row) throw new Error("event is missing or outside the cleared-event scope");
    const stored = eventFromRow(row);
    const errors = validateTextRepairProposal(proposal, stored);
    if (errors.length > 0) throw new Error(`stale_or_invalid: ${errors[0]}`);
    const after = applyTextRepairProposal(stored, proposal);

    const upd = await q(client).query(
      `update public.events
          set title = $2, description = $3
        where id = $1
          and title = $4
          and description is not distinct from $5::text
          and status = 'validated'
          and retired_at is null
        returning id, title, description, event_year, status, retired_at`,
      [proposal.event_id, after.title, after.description, stored.title, stored.description]
    );
    if ((upd.rowCount ?? 0) !== 1) throw new Error("event update affected zero rows or text changed concurrently");
    const afterRow = upd.rows[0];
    const entry = buildTextRepairLogEntry(stored, after);
    const log = await q(client).query(
      `insert into public.event_correction_log
         (run_id, event_id, action, before, after, check_id, applied_by)
       values ($1,$2,'applied',$3::jsonb,$4::jsonb,$5,$6)
       returning id`,
      [
        TEXT_REPAIR_RUN_ID,
        proposal.event_id,
        JSON.stringify(entry.before),
        JSON.stringify({
          title: afterRow.title ?? null,
          description: afterRow.description ?? null,
          event_year: afterRow.event_year ?? null,
          status: afterRow.status ?? null,
          retired_at: afterRow.retired_at ?? null,
        }),
        null,
        TEXT_REPAIR_APPLIED_BY,
      ]
    );
    const staleTranslations = await countTranslationsBecameStale(client, proposal.event_id, row, after);
    await client.query("commit");
    return {
      event_id: proposal.event_id,
      ok: true,
      applied: true,
      log_id: log.rows[0]?.id ?? null,
      before: entry.before,
      after: entry.after,
      translation_rows_became_stale: staleTranslations,
    };
  } catch (e) {
    await client.query("rollback").catch(() => {});
    return { event_id: proposal.event_id, ok: false, applied: false, error: shortError(e) };
  } finally {
    client.release();
  }
}

async function cmdApply(file: string, idsFile: string, commit: boolean): Promise<void> {
  const parsed = parseProposalFile(file);
  const idsParsed = readIdsFile(idsFile);
  const requestedIds = [...new Set(idsParsed.ids)];
  const byId = new Map(parsed.proposals.map((proposal) => [proposal.event_id, proposal]));
  const missingProposals = requestedIds.filter((id) => !byId.has(id));
  const selected = requestedIds.map((id) => byId.get(id)).filter((p): p is TextRepairProposal => p != null);
  const results: Record<string, unknown>[] = [];

  for (const proposal of selected) {
    const validation = await validateProposalAgainstDb(proposal, true);
    if (!validation.ok) {
      results.push({ event_id: proposal.event_id, ok: false, applied: false, errors: validation.errors });
      continue;
    }
    if (!commit) {
      results.push({
        event_id: proposal.event_id,
        ok: true,
        applied: false,
        would_apply: true,
        before: validation.before,
        after: validation.after,
      });
      continue;
    }
    results.push(await applyOneCommitted(proposal));
  }

  const applied = results.filter((result) => result.applied === true).length;
  const failed = results.filter((result) => result.ok !== true).length + missingProposals.length;
  writeJson({
    commit,
    run_id: commit ? TEXT_REPAIR_RUN_ID : null,
    requested: requestedIds.length,
    selected: selected.length,
    applied,
    failed,
    parse_errors: [...parsed.errors, ...idsParsed.errors],
    missing_proposals: missingProposals,
    results,
  });
  if (parsed.errors.length > 0 || idsParsed.errors.length > 0 || missingProposals.length > 0 || failed > 0 || selected.length === 0) {
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  try {
    if (cmd === "list") {
      await cmdList();
    } else if (cmd === "validate") {
      const file = flags.get("file");
      if (!file) throw new Error("validate requires --file");
      await cmdValidate(file);
    } else if (cmd === "apply") {
      const file = flags.get("file");
      const idsFile = flags.get("ids");
      if (!file || !idsFile) throw new Error("apply requires --file and --ids");
      await cmdApply(file, idsFile, hasCommit(flags));
    } else {
      console.error("usage: text-repair-cli.ts list|validate|apply ...");
      process.exitCode = 2;
    }
  } catch (e) {
    console.error(shortError(e));
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
