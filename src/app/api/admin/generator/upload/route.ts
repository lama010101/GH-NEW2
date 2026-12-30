import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/core/adminAuth";
import { getDbPool } from "@/server/db";
import { isUuid } from "@/core/isUuid";
import { RELIABILITY_PLAY_MIN } from "@/core/eventReliability";
import {
  ensureEventImagesBucket,
  sniffImageContentType,
  uploadToEventImagesBucket,
} from "@/core/imageGen/store";

// IMG-FEAT-ADMINUPLOAD-1230-001 — POST /api/admin/generator/upload.
// An admin uploads a replacement image made outside the app. It becomes the
// primary image; the old row, object and flags are kept (ruling 2026-12-30).

export const runtime = "nodejs";

/** Below the 4.5 MB serverless request limit; the panel downscales first. */
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

type Client = {
  query: <T = Record<string, unknown>>(
    text: string,
    values?: unknown[]
  ) => Promise<{ rows: T[] }>;
  release(): void;
};

function fail(status: number, error: string): NextResponse {
  return NextResponse.json({ error }, { status });
}

export async function POST(request: Request) {
  let session;
  try {
    session = await requireAdmin();
  } catch (e) {
    const forbidden = e instanceof Error && e.message === "Forbidden";
    return fail(forbidden ? 403 : 401, forbidden ? "Forbidden" : "Unauthorized");
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail(400, "invalid form body");
  }
  const eventId = form.get("event_id");
  const file = form.get("file");
  const restore = form.get("restore") === "true";
  if (typeof eventId !== "string" || !isUuid(eventId)) return fail(400, "invalid event_id");
  if (!file || typeof file === "string") return fail(400, "file required");
  if (file.size === 0 || file.size > MAX_UPLOAD_BYTES) {
    return fail(400, "file must be between 1 byte and 4 MB");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const contentType = sniffImageContentType(bytes);
  const extension = contentType ? EXTENSIONS[contentType] : undefined;
  if (!contentType || !extension) return fail(400, "only JPEG, PNG or WebP");

  const pool = getDbPool();
  const event = await pool.query<{ id: string }>(
    `SELECT id FROM events WHERE id = $1`,
    [eventId]
  );
  if (!event.rows[0]) return fail(404, "event not found");

  const storagePath = `events/${eventId}/${randomUUID()}.${extension}`;
  let url: string;
  try {
    await ensureEventImagesBucket();
    url = await uploadToEventImagesBucket(storagePath, bytes, contentType);
  } catch {
    return fail(502, "storage upload failed");
  }

  const client = await (pool as unknown as { connect(): Promise<Client> }).connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO images (event_id, url, storage_path, ai_generated, display_order)
       VALUES ($1, $2, $3, true,
         COALESCE((SELECT MIN(display_order) FROM images WHERE event_id = $1), 0) - 1)`,
      [eventId, url, storagePath]
    );
    await client.query(
      `INSERT INTO image_generation_log
         (admin_user_id, event_id, model_id, provider, prompt, image_url, storage_path, cost_usd, status)
       VALUES ($1, $2, 'google-flow', 'manual', 'manual upload', $3, $4, 0, 'accepted')`,
      [session.user.id, eventId, url, storagePath]
    );
    let restored = false;
    if (restore) {
      // Only events whose text is proven go back into play.
      const res = await client.query<{ id: string }>(
        `UPDATE events SET retired_at = NULL
         WHERE id = $1 AND retired_at IS NOT NULL AND status = 'validated'
           AND EXISTS (SELECT 1 FROM event_reliability r
                       WHERE r.event_id = events.id AND r.reliability >= $2)
         RETURNING id`,
        [eventId, RELIABILITY_PLAY_MIN]
      );
      restored = res.rows.length > 0;
    }
    await client.query("COMMIT");
    return NextResponse.json({ ok: true, url, restored });
  } catch {
    await client.query("ROLLBACK").catch(() => undefined);
    return fail(500, "database write failed");
  } finally {
    client.release();
  }
}
