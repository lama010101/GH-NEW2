// IMG-DB-REWRITEURLS-1222-1002 — pure helpers for rewriting Firebase media
// URLs to the already-copied Supabase Storage objects. No I/O, env, network,
// or database access here.

import { extractFirebaseObjectPath, FIREBASE_HOST_PREFIX } from "./firebaseCopyHelpers";

export interface RewriteManifestLine {
  old_url?: unknown;
  key?: unknown;
  new_url?: unknown;
}

export interface RewriteMappingEntry {
  objectPath: string;
  key: string;
  newUrl: string;
}

export function buildRewriteMapping(lines: Iterable<RewriteManifestLine>): Map<string, RewriteMappingEntry> {
  const out = new Map<string, RewriteMappingEntry>();
  for (const line of lines) {
    if (typeof line.old_url !== "string") continue;
    if (typeof line.key !== "string" || line.key.length === 0) continue;
    if (typeof line.new_url !== "string" || !line.new_url.startsWith("https://")) continue;
    const objectPath = extractFirebaseObjectPath(line.old_url);
    if (!objectPath) continue;
    const next = { objectPath, key: line.key, newUrl: line.new_url };
    const existing = out.get(objectPath);
    if (!existing) {
      out.set(objectPath, next);
    } else if (existing.key !== next.key || existing.newUrl !== next.newUrl) {
      throw new Error(`conflicting manifest mappings for ${objectPath}`);
    }
  }
  return out;
}

export type ForwardRewritePlan =
  | { kind: "update"; objectPath: string; key: string; newUrl: string }
  | { kind: "noop"; reason: "not-firebase-url" }
  | { kind: "invalid-firebase-url"; reason: "object-path-not-found" }
  | { kind: "missing-mapping"; objectPath: string };

export function planForwardRewrite(
  currentUrl: string,
  mapping: ReadonlyMap<string, RewriteMappingEntry>
): ForwardRewritePlan {
  if (!currentUrl.startsWith(FIREBASE_HOST_PREFIX)) {
    return { kind: "noop", reason: "not-firebase-url" };
  }
  const objectPath = extractFirebaseObjectPath(currentUrl);
  if (!objectPath) {
    return { kind: "invalid-firebase-url", reason: "object-path-not-found" };
  }
  const entry = mapping.get(objectPath);
  if (!entry) {
    return { kind: "missing-mapping", objectPath };
  }
  return { kind: "update", objectPath, key: entry.key, newUrl: entry.newUrl };
}

export type SessionPlayerForwardPlan =
  | { kind: "update"; gameId: string; playerId: string; objectPath: string; key: string; newUrl: string }
  | { kind: "noop"; gameId: string; playerId: string; reason: "not-firebase-url" }
  | { kind: "invalid-firebase-url"; gameId: string; playerId: string; reason: "object-path-not-found" }
  | { kind: "missing-mapping"; gameId: string; playerId: string; objectPath: string };

export function planSessionPlayerForward(
  row: { game_id: string; player_id: string; avatar_url: string },
  mapping: ReadonlyMap<string, RewriteMappingEntry>
): SessionPlayerForwardPlan {
  const plan = planForwardRewrite(row.avatar_url, mapping);
  if (plan.kind === "update") {
    return { kind: "update", gameId: row.game_id, playerId: row.player_id, objectPath: plan.objectPath, key: plan.key, newUrl: plan.newUrl };
  }
  if (plan.kind === "missing-mapping") {
    return { kind: "missing-mapping", gameId: row.game_id, playerId: row.player_id, objectPath: plan.objectPath };
  }
  if (plan.kind === "invalid-firebase-url") {
    return { kind: "invalid-firebase-url", gameId: row.game_id, playerId: row.player_id, reason: plan.reason };
  }
  return { kind: "noop", gameId: row.game_id, playerId: row.player_id, reason: plan.reason };
}

export type RollbackRewritePlan =
  | { kind: "restore"; oldUrl: string }
  | { kind: "noop"; reason: "already-old-value" }
  | { kind: "conflict"; reason: "current-value-is-neither-old-nor-new" };

export function planRollbackRewrite(currentUrl: string, oldUrl: string, newUrl: string): RollbackRewritePlan {
  if (currentUrl === newUrl) return { kind: "restore", oldUrl };
  if (currentUrl === oldUrl) return { kind: "noop", reason: "already-old-value" };
  return { kind: "conflict", reason: "current-value-is-neither-old-nor-new" };
}

export type SessionPlayerRollbackPlan =
  | { kind: "restore"; gameId: string; playerId: string; oldUrl: string }
  | { kind: "noop"; gameId: string; playerId: string; reason: "already-old-value" }
  | { kind: "conflict"; gameId: string; playerId: string; reason: "current-value-is-neither-old-nor-new" };

export function planSessionPlayerRollback(
  row: { game_id: string; player_id: string; current_url: string; old_url: string },
  newUrl: string
): SessionPlayerRollbackPlan {
  const plan = planRollbackRewrite(row.current_url, row.old_url, newUrl);
  if (plan.kind === "restore") return { kind: "restore", gameId: row.game_id, playerId: row.player_id, oldUrl: plan.oldUrl };
  if (plan.kind === "noop") return { kind: "noop", gameId: row.game_id, playerId: row.player_id, reason: plan.reason };
  return { kind: "conflict", gameId: row.game_id, playerId: row.player_id, reason: plan.reason };
}
