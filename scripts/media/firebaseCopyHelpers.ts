// IMG-BUILD-COPYFIREBASE-1221-999 — pure helpers for the Firebase -> Supabase
// Storage copy script. No I/O, no env, no network: fully unit-testable.

import { createHash } from "node:crypto";

export const FIREBASE_HOST_PREFIX = "https://firebasestorage.googleapis.com/";

export type InventorySource = "image" | "avatar" | "profile";

export interface InventoryItem {
  source: InventorySource;
  rowId: string;
  url: string;
  objectPath: string;
}

/**
 * Extract the decoded Firebase object path (no query string) from a
 * firebasestorage.googleapis.com download URL of the form:
 *   https://firebasestorage.googleapis.com/v0/b/<bucket>/o/<urlencoded-path>?alt=media&token=...
 * Returns null when the URL does not match that shape.
 */
export function extractFirebaseObjectPath(url: string): string | null {
  if (!url.startsWith(FIREBASE_HOST_PREFIX)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.hostname !== "firebasestorage.googleapis.com") return null;
  const m = parsed.pathname.match(/^\/v0\/b\/[^/]+\/o\/(.+)$/);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

/**
 * Map an image/* content-type to a file extension.
 * image/jpeg -> jpg, image/png -> png, image/webp -> webp, image/gif -> gif,
 * image/avif -> avif. Anything else (including non-image types) -> null,
 * which the caller must treat as a failure and never upload.
 */
export function extFromContentType(contentType: string | null | undefined): string | null {
  if (!contentType) return null;
  const base = contentType.split(";")[0].trim().toLowerCase();
  switch (base) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    case "image/avif":
      return "avif";
    default:
      return null;
  }
}

export function keyForImage(rowId: string, ext: string): string {
  return `events/${rowId}.${ext}`;
}

export function keyForAvatar(rowId: string, ext: string): string {
  return `avatars/${rowId}.${ext}`;
}

/**
 * Deterministic key for profile-only avatar URLs: first 32 hex chars of the
 * sha256 of the Firebase object path.
 */
export function keyForProfileAvatar(objectPath: string, ext: string): string {
  const hash = createHash("sha256").update(objectPath, "utf8").digest("hex").slice(0, 32);
  return `profile-avatars/${hash}.${ext}`;
}

/**
 * Derive the storage key for an inventory item once the content-type
 * extension is known.
 */
export function keyForItem(item: InventoryItem, ext: string): string {
  if (item.source === "image") return keyForImage(item.rowId, ext);
  if (item.source === "avatar") return keyForAvatar(item.rowId, ext);
  return keyForProfileAvatar(item.objectPath, ext);
}

/**
 * Deduplicate inventory items by Firebase object path, keeping the first
 * occurrence in input order (caller controls source priority by ordering).
 */
export function dedupeByObjectPath(items: InventoryItem[]): InventoryItem[] {
  const seen = new Set<string>();
  const out: InventoryItem[] = [];
  for (const item of items) {
    if (seen.has(item.objectPath)) continue;
    seen.add(item.objectPath);
    out.push(item);
  }
  return out;
}

/** sha256 hex of a byte buffer. */
export function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
