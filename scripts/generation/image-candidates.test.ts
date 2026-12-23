import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

function csvColumns(list: string): string[] {
  return list
    .split(",")
    .map((part) => part.trim().match(/^([a-z][a-z0-9_]*)\b/i)?.[1])
    .filter((v): v is string => typeof v === "string");
}

function imageLogStatements(script: string): string[] {
  return [...script.matchAll(/`([^`]*image_generation_log[^`]*)`/gi)].map((m) => m[1]);
}

function columnsNamedInImageLogSql(script: string): string[] {
  const out = new Set<string>();
  for (const sql of imageLogStatements(script)) {
    const insert = /insert\s+into\s+image_generation_log\s*\(([^)]+)\)/i.exec(sql);
    if (insert) for (const c of csvColumns(insert[1])) out.add(c);

    const select = /select\s+([\s\S]*?)\s+from\s+image_generation_log\b/i.exec(sql);
    if (select) for (const c of csvColumns(select[1])) out.add(c);

    const update = /update\s+image_generation_log\s+set\s+([\s\S]*?)\s+where\b/i.exec(sql);
    if (update) {
      for (const m of update[1].matchAll(/\b([a-z][a-z0-9_]*)\s*=/gi)) out.add(m[1]);
    }

    for (const m of sql.matchAll(/\b(?:where|and|or)\s+([a-z][a-z0-9_]*)\s*=/gi)) out.add(m[1]);
    for (const m of sql.matchAll(/\b(?:returning|order\s+by)\s+([a-z][a-z0-9_]*)\b/gi)) out.add(m[1]);
  }
  return [...out].sort();
}

function migrationColumns(sql: string): string[] {
  const body = /create\s+table\s+if\s+not\s+exists\s+public\.image_generation_log\s*\(([\s\S]*?)\n\);/i.exec(sql)?.[1] ?? "";
  return body
    .split("\n")
    .map((line) => line.trim().match(/^([a-z][a-z0-9_]*)\s+/)?.[1])
    .filter((v): v is string => typeof v === "string")
    .sort();
}

describe("image-candidates image_generation_log schema contract", () => {
  it("names only columns present in the existing image_generation_log migration", () => {
    const script = readFileSync("scripts/generation/image-candidates.ts", "utf8");
    const migration = readFileSync("supabase/migrations/20261122180000_image_generation_log.sql", "utf8");
    const named = columnsNamedInImageLogSql(script);
    const existing = migrationColumns(migration);
    expect(named.length).toBeGreaterThan(0);
    expect(existing).toEqual([
      "admin_user_id",
      "candidate_id",
      "cost_usd",
      "created_at",
      "duration_ms",
      "error",
      "event_id",
      "id",
      "image_url",
      "model_id",
      "negative_prompt",
      "prompt",
      "provider",
      "status",
      "storage_path",
    ]);
    for (const column of named) expect(existing, column).toContain(column);
  });
});
