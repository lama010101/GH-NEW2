// IMG-BUILD-COPYFIREBASE-1221-999 — copy Firebase-hosted event images and
// avatars into the Supabase Storage bucket `event-images`.
//
// COPY ONLY: no database writes of any kind. Objects only, upsert false.
//
//   --dry-run        inventory + GET-status probe only, no upload (DEFAULT)
//   --execute        perform the copy
//   --limit N        cap the number of distinct objects processed
//   --concurrency N  parallel workers (default 4, max 6)
//
// Manifest: D:\gh-audits\mediamigr-1221\manifest.jsonl (outside the repo),
// one JSON line per object. Restart-safe: objects already copied or
// skipped-identical in the manifest are verified against the live object
// and counted as skipped-identical without re-downloading or re-uploading.
//
// Secret safety: never prints env values; firebase download tokens are
// redacted in all console output (full URLs only in the manifest, which is
// outside the repo as mandated by the prompt).

import { config } from "dotenv";
config({ path: ".env.local" });

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { Pool } from "pg";
import {
  FIREBASE_HOST_PREFIX,
  dedupeByObjectPath,
  extFromContentType,
  extractFirebaseObjectPath,
  keyForItem,
  sha256Hex,
  type InventoryItem,
} from "./firebaseCopyHelpers";

const BUCKET = "event-images";
const MANIFEST_DIR = "D:/gh-audits/mediamigr-1221";
const MANIFEST_PATH = `${MANIFEST_DIR}/manifest.jsonl`;
const MAX_OBJECT_BYTES = 15 * 1024 * 1024;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB safety stop
const MAX_FAILURE_RATIO = 0.02;
const MAX_TRIES = 4;

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

interface CliArgs {
  execute: boolean;
  limit: number | null;
  concurrency: number;
}

function parseArgs(argv: string[]): CliArgs {
  let execute = false;
  let limit: number | null = null;
  let concurrency = 4;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--execute") execute = true;
    else if (arg === "--dry-run") execute = false;
    else if (arg.startsWith("--limit=")) {
      limit = Number.parseInt(arg.split("=")[1], 10);
    } else if (arg === "--limit") {
      limit = Number.parseInt(argv[++i], 10);
    } else if (arg.startsWith("--concurrency=")) {
      concurrency = Number.parseInt(arg.split("=")[1], 10);
    } else if (arg === "--concurrency") {
      concurrency = Number.parseInt(argv[++i], 10);
    }
  }
  if (limit !== null && (!Number.isFinite(limit) || limit <= 0)) throw new Error("invalid --limit");
  if (!Number.isFinite(concurrency) || concurrency <= 0) throw new Error("invalid --concurrency");
  if (concurrency > 6) concurrency = 6;
  return { execute, limit, concurrency };
}

// ---------------------------------------------------------------------------
// Env / clients (never printed)
// ---------------------------------------------------------------------------

function requireEnv(name: string, alts: string[] = []): string {
  for (const n of [name, ...alts]) {
    const v = process.env[n];
    if (v) return v;
  }
  console.error(`missing env var ${name}${alts.length ? ` (or ${alts.join("/")})` : ""}`);
  process.exit(1);
}

function redact(url: string): string {
  return url.replace(/([?&]token=)[^&]+/, "$1[REDACTED]");
}

// ---------------------------------------------------------------------------
// Inventory (READ-ONLY SQL)
// ---------------------------------------------------------------------------

async function inventory(pool: Pool): Promise<{
  items: InventoryItem[];
  counts: { images: number; avatars: number; profiles: number; distinct: number };
  runwareRows: { id: string; url: string }[];
  skippedNoPath: number;
}> {
  const imagesQ = pool.query<{ id: string; url: string }>(
    "select id, url from public.images where url like $1",
    [`${FIREBASE_HOST_PREFIX}%`]
  );
  const avatarsQ = pool.query<{ id: string; url: string }>(
    "select id, coalesce(firebase_url, image_url) as url from public.avatars where coalesce(firebase_url, image_url) like $1",
    [`${FIREBASE_HOST_PREFIX}%`]
  );
  const profilesQ = pool.query<{ id: string; avatar_url: string }>(
    "select id, avatar_url from public.profiles where avatar_url like $1",
    [`${FIREBASE_HOST_PREFIX}%`]
  );
  const runwareQ = pool.query<{ id: string; url: string }>(
    "select id, url from public.images where url like '%im.runware.ai%'"
  );
  const [images, avatars, profiles, runware] = await Promise.all([imagesQ, avatarsQ, profilesQ, runwareQ]);

  const all: InventoryItem[] = [];
  let skippedNoPath = 0;
  const push = (source: InventoryItem["source"], rowId: string, url: string | null) => {
    if (!url) return;
    const objectPath = extractFirebaseObjectPath(url);
    if (!objectPath) {
      skippedNoPath += 1;
      return;
    }
    all.push({ source, rowId, url, objectPath });
  };
  // Priority order: images, then avatars, then profiles (first occurrence wins).
  // A profile URL already covered by an avatars row collapses in the dedupe
  // because both resolve to the same Firebase object path.
  for (const r of images.rows) push("image", r.id, r.url);
  for (const r of avatars.rows) push("avatar", r.id, r.url);
  for (const r of profiles.rows) push("profile", r.id, r.avatar_url);

  const items = dedupeByObjectPath(all);
  return {
    items,
    counts: {
      images: images.rows.length,
      avatars: avatars.rows.length,
      profiles: profiles.rows.length,
      distinct: items.length,
    },
    runwareRows: runware.rows,
    skippedNoPath,
  };
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

interface ManifestLine {
  table: string;
  row_id: string | null;
  old_url: string;
  key: string | null;
  new_url: string | null;
  sha256: string | null;
  bytes: number | null;
  content_type: string | null;
  status: string;
  error?: string;
}

function loadManifest(): { byUrl: Map<string, ManifestLine>; count: number } {
  const byUrl = new Map<string, ManifestLine>();
  if (!existsSync(MANIFEST_PATH)) return { byUrl, count: 0 };
  let count = 0;
  for (const line of readFileSync(MANIFEST_PATH, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line) as ManifestLine;
      count += 1;
      if (
        (rec.status === "copied" || rec.status === "skipped-identical") &&
        rec.key &&
        rec.sha256 &&
        !byUrl.has(rec.old_url)
      ) {
        byUrl.set(rec.old_url, rec);
      }
    } catch {
      // ignore malformed lines
    }
  }
  return { byUrl, count };
}

function appendManifest(rec: ManifestLine): void {
  mkdirSync(MANIFEST_DIR, { recursive: true });
  appendFileSync(MANIFEST_PATH, JSON.stringify(rec) + "\n", "utf8");
}

// ---------------------------------------------------------------------------
// Copy pipeline
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type FetchResult =
  | { ok: true; status: number; contentType: string; bytes: Buffer }
  | { ok: false; status: number | null; error: string };

async function fetchFirebase(url: string): Promise<FetchResult> {
  let lastErr = "";
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    try {
      const resp = await fetch(url);
      if (resp.status === 402 || resp.status === 403 || resp.status === 404) {
        return { ok: false, status: resp.status, error: `hard-http-${resp.status}` };
      }
      if (resp.status >= 500) {
        lastErr = `http-${resp.status}`;
        if (attempt < MAX_TRIES) {
          await sleep(500 * 2 ** (attempt - 1));
          continue;
        }
        return { ok: false, status: resp.status, error: `http-${resp.status}-retries-exhausted` };
      }
      if (resp.status !== 200) {
        return { ok: false, status: resp.status, error: `unexpected-http-${resp.status}` };
      }
      const contentType = resp.headers.get("content-type") ?? "";
      const buf = Buffer.from(await resp.arrayBuffer());
      return { ok: true, status: 200, contentType, bytes: buf };
    } catch (e) {
      lastErr = `network:${(e as Error).message}`;
      if (attempt < MAX_TRIES) {
        await sleep(500 * 2 ** (attempt - 1));
        continue;
      }
      return { ok: false, status: null, error: lastErr };
    }
  }
  return { ok: false, status: null, error: lastErr || "unknown" };
}

async function fetchStatusOnly(
  url: string
): Promise<{ status: number; contentType: string; contentLength: number } | { status: number | null; error: string }> {
  let lastErr = "";
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    try {
      const resp = await fetch(url);
      if (resp.status === 402 || resp.status === 403 || resp.status === 404) {
        await resp.body?.cancel().catch(() => undefined);
        return { status: resp.status, error: `hard-http-${resp.status}` };
      }
      if (resp.status >= 500) {
        await resp.body?.cancel().catch(() => undefined);
        lastErr = `http-${resp.status}`;
        if (attempt < MAX_TRIES) {
          await sleep(500 * 2 ** (attempt - 1));
          continue;
        }
        return { status: resp.status, error: `http-${resp.status}-retries-exhausted` };
      }
      const contentType = resp.headers.get("content-type") ?? "";
      const contentLength = Number.parseInt(resp.headers.get("content-length") ?? "0", 10) || 0;
      await resp.body?.cancel().catch(() => undefined);
      return { status: resp.status, contentType, contentLength };
    } catch (e) {
      lastErr = `network:${(e as Error).message}`;
      if (attempt < MAX_TRIES) {
        await sleep(500 * 2 ** (attempt - 1));
        continue;
      }
      return { status: null, error: lastErr };
    }
  }
  return { status: null, error: lastErr || "unknown" };
}

function publicUrl(supabaseUrl: string, key: string): string {
  return `${supabaseUrl}/storage/v1/object/public/${BUCKET}/${key}`;
}

type ProcessResult =
  | { kind: "copied" | "skipped-identical"; key: string; sha256: string; bytes: number; contentType: string }
  | { kind: "failed"; key: string | null; error: string };

async function verifyPublicObject(
  key: string,
  expectedSha: string,
  expectedCt: string,
  supabaseUrl: string
): Promise<string | null> {
  let lastErr = "verify-unknown";
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    try {
      const verify = await fetch(publicUrl(supabaseUrl, key));
      if (!verify.ok) {
        if (verify.status >= 500 && attempt < MAX_TRIES) {
          lastErr = `verify-http-${verify.status}`;
          await sleep(500 * 2 ** (attempt - 1));
          continue;
        }
        return `verify-http-${verify.status}`;
      }
      const vBytes = Buffer.from(await verify.arrayBuffer());
      const vSha = sha256Hex(vBytes);
      const vCt = (verify.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (vSha !== expectedSha) return "verify-mismatch-sha256";
      if (vCt !== expectedCt) return `verify-mismatch-content-type:${vCt}`;
      return null;
    } catch (e) {
      lastErr = `verify-network:${(e as Error).message}`;
      if (attempt < MAX_TRIES) {
        await sleep(500 * 2 ** (attempt - 1));
        continue;
      }
    }
  }
  return lastErr;
}

async function processObject(
  item: InventoryItem,
  supabase: SupabaseClient,
  supabaseUrl: string
): Promise<ProcessResult> {
  const res = await fetchFirebase(item.url);
  if (!res.ok) {
    return { kind: "failed", key: null, error: res.error };
  }
  const contentType = res.contentType.split(";")[0].trim().toLowerCase();
  const ext = extFromContentType(res.contentType);
  if (!ext) {
    return { kind: "failed", key: null, error: `non-image-content-type:${res.contentType || "none"}` };
  }
  if (res.bytes.byteLength === 0) {
    return { kind: "failed", key: null, error: "empty-object" };
  }
  if (res.bytes.byteLength >= MAX_OBJECT_BYTES) {
    return { kind: "failed", key: null, error: "object-too-large" };
  }
  const key = keyForItem(item, ext);
  const sha = sha256Hex(res.bytes);

  // Upload with upsert:false — never overwrite.
  const { error: upErr } = await supabase.storage.from(BUCKET).upload(key, res.bytes, {
    contentType,
    cacheControl: "31536000",
    upsert: false,
  });

  let alreadyExists = false;
  if (upErr) {
    const msg = `${upErr.message ?? upErr}`;
    if (/already exists|duplicate|409/i.test(msg)) {
      alreadyExists = true;
    } else {
      return { kind: "failed", key, error: `upload:${msg.slice(0, 120)}` };
    }
  }

  const vErr = await verifyPublicObject(key, sha, contentType, supabaseUrl);
  if (vErr) {
    return { kind: "failed", key, error: vErr };
  }

  return {
    kind: alreadyExists ? "skipped-identical" : "copied",
    key,
    sha256: sha,
    bytes: res.bytes.byteLength,
    contentType,
  };
}

/**
 * Resume path: the object was already copied+verified in a previous run.
 * Re-verify the live public object against the manifest sha256 (cheap GET,
 * no firebase download, no upload) and count it as skipped-identical.
 */
async function processResumed(
  item: InventoryItem,
  prev: ManifestLine,
  supabaseUrl: string
): Promise<ProcessResult> {
  const key = prev.key as string;
  const ct = prev.content_type ?? "";
  const vErr = await verifyPublicObject(key, prev.sha256 as string, ct, supabaseUrl);
  if (vErr) {
    return { kind: "failed", key, error: `resume-${vErr}` };
  }
  return {
    kind: "skipped-identical",
    key,
    sha256: prev.sha256 as string,
    bytes: prev.bytes ?? 0,
    contentType: ct,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const mode = args.execute ? "EXECUTE" : "DRY-RUN";
  console.log(`mode=${mode} limit=${args.limit ?? "none"} concurrency=${args.concurrency}`);

  const dbConnection = requireEnv("SUPABASE_DB_CONNECTION");
  const supabaseUrl = requireEnv("SUPABASE_URL", ["NEXT_PUBLIC_SUPABASE_URL"]);
  const secretKey = requireEnv("SUPABASE_SECRET_KEY_PROD", ["SUPABASE_SERVICE_ROLE_KEY"]);

  const pool = new Pool({ connectionString: dbConnection, ssl: { rejectUnauthorized: false }, max: 2 });
  const supabase = createClient(supabaseUrl, secretKey, { auth: { persistSession: false } });

  try {
    console.log("--- INVENTORY (read-only) ---");
    const inv = await inventory(pool);
    console.log(`images rows on firebase host:    ${inv.counts.images}`);
    console.log(`avatars rows on firebase host:   ${inv.counts.avatars}`);
    console.log(`profiles rows on firebase host:  ${inv.counts.profiles}`);
    console.log(`distinct objects after dedupe:   ${inv.counts.distinct}`);
    console.log(`rows skipped (unparseable path): ${inv.skippedNoPath}`);
    console.log(`dead im.runware.ai image rows:   ${inv.runwareRows.length}`);
    for (const r of inv.runwareRows) console.log(`  runware row id=${r.id} url=${redact(r.url)}`);

    const manifest = loadManifest();
    if (manifest.count > 0) {
      console.log(`manifest: ${manifest.count} lines, ${manifest.byUrl.size} objects already verified (resume)`);
    }

    let work = inv.items;
    if (args.limit) work = work.slice(0, args.limit);
    console.log(`objects to process this run: ${work.length}`);
    console.log("---");

    let copied = 0;
    let skippedIdentical = 0;
    let failed = 0;
    let totalBytes = 0;
    let stopped = false;
    const failures: { item: InventoryItem; error: string }[] = [];

    const recordSuccess = (item: InventoryItem, result: Extract<ProcessResult, { kind: "copied" | "skipped-identical" }>) => {
      appendManifest({
        table: item.source,
        row_id: item.rowId,
        old_url: item.url,
        key: result.key,
        new_url: publicUrl(supabaseUrl, result.key),
        sha256: result.sha256,
        bytes: result.bytes,
        content_type: result.contentType,
        status: result.kind,
      });
    };

    const queue = [...work];
    const worker = async () => {
      while (!stopped) {
        const item = queue.shift();
        if (!item) return;

        let result: ProcessResult;
        if (!args.execute) {
          const probe = await fetchStatusOnly(item.url);
          if ("error" in probe) {
            result = { kind: "failed", key: null, error: probe.error };
          } else {
            const ext = extFromContentType(probe.contentType);
            const probeCt = probe.contentType.split(";")[0].trim().toLowerCase();
            if (probe.status !== 200) {
              result = { kind: "failed", key: null, error: `unexpected-http-${probe.status}` };
            } else if (!ext) {
              result = { kind: "failed", key: null, error: `non-image-content-type:${probe.contentType || "none"}` };
            } else {
              const key = keyForItem(item, ext);
              const already = manifest.byUrl.has(item.url) ? " (already in manifest)" : "";
              console.log(
                `[dry] ${item.source}/${item.rowId} status=${probe.status} ct=${probeCt} key=${key} bytes~${probe.contentLength}${already}`
              );
              totalBytes += probe.contentLength;
              continue;
            }
          }
        } else {
          const prev = manifest.byUrl.get(item.url);
          try {
            result = prev
              ? await processResumed(item, prev, supabaseUrl)
              : await processObject(item, supabase, supabaseUrl);
          } catch (e) {
            // catch-all: a single object's unexpected error must never crash
            // the run — it is recorded as a failure for that object only.
            result = { kind: "failed", key: prev?.key ?? null, error: `unexpected:${(e as Error).message}` };
          }
        }

        if (result.kind === "copied" || result.kind === "skipped-identical") {
          recordSuccess(item, result);
          if (result.kind === "copied") {
            copied += 1;
            console.log(`[copied] ${result.key} bytes=${result.bytes}`);
          } else {
            skippedIdentical += 1;
          }
          totalBytes += result.bytes;
        } else if (result.kind === "failed") {
          failed += 1;
          failures.push({ item, error: result.error });
          appendManifest({
            table: item.source,
            row_id: item.rowId,
            old_url: item.url,
            key: result.key,
            new_url: null,
            sha256: null,
            bytes: null,
            content_type: null,
            status: "failed",
            error: result.error,
          });
          console.log(`[fail] ${item.source}/${item.rowId} ${result.error} ${redact(item.url)}`);
        }

        if (totalBytes > MAX_TOTAL_BYTES) {
          stopped = true;
          console.log("SAFETY STOP: total bytes exceed 2 GB");
        }
        const processed = copied + skippedIdentical + failed;
        if (processed >= 20 && failed / processed > MAX_FAILURE_RATIO) {
          stopped = true;
          console.log(`SAFETY STOP: failure ratio exceeds 2% (${failed}/${processed})`);
        }
      }
    };
    await Promise.all(Array.from({ length: args.concurrency }, () => worker()));

    console.log("--- RESULT ---");
    console.log(`copied:             ${copied}`);
    console.log(`skipped-identical:  ${skippedIdentical}`);
    console.log(`failed:             ${failed}`);
    console.log(`total bytes:        ${totalBytes}`);
    if (failures.length) {
      const byClass = new Map<string, number>();
      for (const f of failures) {
        const cls = f.error.split(":")[0] ?? "unknown";
        byClass.set(cls, (byClass.get(cls) ?? 0) + 1);
      }
      console.log("failure classes:");
      for (const [cls, n] of [...byClass.entries()].sort()) console.log(`  ${cls}: ${n}`);
    }
    if (stopped) {
      console.log("STOPPED EARLY (safety)");
      process.exitCode = 2;
    }
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error("fatal:", (e as Error).message);
  process.exit(1);
});
