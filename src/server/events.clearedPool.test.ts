// MP-BUILD-CLEAREDPOOL-1230-001
// Session draws take cleared events first and top up only the shortfall.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { dbPool } from "./db";
import { fetchRandomEventsForSession } from "./events";
import { RELIABILITY_PLAY_MIN } from "@/core/eventReliability";

vi.mock("./db", () => ({ dbPool: { query: vi.fn() } }));
vi.mock("./mappers/eventMapper", () => ({
  mapEventRowToEventRecord: (row: { id: string }) => ({ id: row.id }),
}));

const PREVIOUS = "00000000-0000-0000-0000-000000000009";

function fakeDb(clearedIds: string[], otherIds: string[]) {
  const draws: { sql: string; params: unknown[] }[] = [];
  vi.mocked(dbPool.query).mockImplementation(async (sql: string, params?: unknown[]): Promise<any> => {
    if (sql.includes("ORDER BY RANDOM()")) {
      draws.push({ sql, params: params ?? [] });
      const limit = params![params!.length - 1] as number;
      const pool = sql.includes("event_reliability") ? clearedIds : otherIds;
      return { rows: pool.slice(0, limit).map((id) => ({ id })) };
    }
    return { rows: (params![0] as string[]).map((id) => ({ id })) };
  });
  return draws;
}

beforeEach(() => {
  vi.mocked(dbPool.query).mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("fetchRandomEventsForSession cleared pool", () => {
  it("draws only cleared events when there are enough", async () => {
    const draws = fakeDb(["c1", "c2", "c3"], ["o1"]);
    const events = await fetchRandomEventsForSession(3, { minYear: 1900 });
    expect(events.map((e) => e.id)).toEqual(["c1", "c2", "c3"]);
    expect(draws).toHaveLength(1);
    expect(draws[0].params).toContain(RELIABILITY_PLAY_MIN);
    expect(draws[0].sql).toContain("e.event_kind = 'scene'");
  });

  it("tops up only the shortfall, without duplicates, keeping the filters", async () => {
    const draws = fakeDb(["c1"], ["o1", "o2", "o3"]);
    const events = await fetchRandomEventsForSession(3, {
      excludeEventIds: [PREVIOUS],
      minYear: 1900,
      regions: ["Asia"],
    });
    expect(events.map((e) => e.id)).toEqual(["c1", "o1", "o2"]);
    expect(draws[1].sql).not.toContain("event_reliability");
    expect(draws[1].params).toEqual([[PREVIOUS, "c1"], 1900, ["Asia"], 2]);
  });
});
