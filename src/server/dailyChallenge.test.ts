import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dailySeed, selectDailyEventIds } from "@/core/dailySeed";
import { dbPool } from "./db";
import { getOrCreateDailyChallenge } from "./dailyChallenge";

vi.mock("./db", () => ({
  dbPool: {
    query: vi.fn(),
  },
}));

const DATE = "2030-02-03";

function makeIds(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}-${String(i + 1).padStart(3, "0")}`);
}

type MockInput = {
  eligible: string[];
  provenTrue: string[];
  recentRows?: string[][];
  provenError?: Error;
  existingRow?: { date: string; seed: string; event_ids: string[] };
};

let insertedParams: unknown[] | null;

function mockDb(input: MockInput): void {
  insertedParams = null;
  let dateSelects = 0;
  const recentRows = input.recentRows ?? [];
  vi.mocked(dbPool.query).mockImplementation(async (sql: string, params?: unknown[]): Promise<any> => {
    const text = String(sql);
    if (text.includes("INSERT INTO daily_challenges")) {
      insertedParams = params ? [...params] : null;
      return { rows: [] };
    }
    if (text.includes("FROM daily_challenges") && text.includes("ORDER BY date DESC")) {
      return { rows: recentRows.map((event_ids) => ({ event_ids })) };
    }
    if (text.includes("FROM daily_challenges WHERE date = $1")) {
      dateSelects++;
      if (input.existingRow) return { rows: [input.existingRow] };
      if (dateSelects === 1) return { rows: [] };
      return {
        rows: [
          {
            date: DATE,
            seed: String(dailySeed(DATE)),
            event_ids: (insertedParams?.[2] as string[] | undefined) ?? [],
          },
        ],
      };
    }
    if (text.includes("FROM event_reliability")) {
      if (input.provenError) throw input.provenError;
      return { rows: input.provenTrue.map((event_id) => ({ event_id })) };
    }
    if (text.includes("FROM events e")) {
      return { rows: input.eligible.map((id) => ({ id })) };
    }
    throw new Error(`unexpected query: ${text}`);
  });
}

function insertedEventIds(): string[] {
  expect(insertedParams).not.toBeNull();
  return insertedParams?.[2] as string[];
}

function expectedSelection(pool: string[]): string[] {
  return selectDailyEventIds(dailySeed(DATE), pool);
}

beforeEach(() => {
  vi.mocked(dbPool.query).mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("getOrCreateDailyChallenge cleared-event pool", () => {
  it("uses the cleared-only pool when at least 100 eligible events are proven true", async () => {
    const cleared = makeIds("cleared", 100);
    const uncleared = makeIds("uncleared", 5);
    mockDb({
      eligible: [...cleared, ...uncleared],
      provenTrue: cleared,
    });

    await getOrCreateDailyChallenge(DATE);

    expect(insertedEventIds()).toEqual(expectedSelection(cleared));
    expect(insertedEventIds().every((id) => cleared.includes(id))).toBe(true);
  });

  it("excludes events that appeared in the 14 most recent daily_challenges rows", async () => {
    const cleared = makeIds("cleared", 100);
    const recent = cleared.slice(0, 14);
    mockDb({
      eligible: cleared,
      provenTrue: cleared,
      recentRows: recent.map((id) => [id]),
    });

    await getOrCreateDailyChallenge(DATE);

    expect(insertedEventIds()).toEqual(expectedSelection(cleared.slice(14)));
    expect(insertedEventIds().some((id) => recent.includes(id))).toBe(false);
    const recentQuery = vi.mocked(dbPool.query).mock.calls.find(([sql]) =>
      String(sql).includes("ORDER BY date DESC")
    );
    expect(recentQuery?.[1]).toEqual([14]);
  });

  it("falls back to the full eligible pool when the cleared intersection is below 100", async () => {
    const cleared = makeIds("cleared", 99);
    const uncleared = makeIds("uncleared", 6);
    const eligible = [...cleared, ...uncleared];
    mockDb({ eligible, provenTrue: cleared });

    await getOrCreateDailyChallenge(DATE);

    expect(insertedEventIds()).toEqual(expectedSelection(eligible));
  });

  it("falls back to the full eligible pool when the reliability query throws", async () => {
    const cleared = makeIds("cleared", 100);
    const uncleared = makeIds("uncleared", 5);
    const eligible = [...cleared, ...uncleared];
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockDb({
      eligible,
      provenTrue: [],
      provenError: new Error("reliability relation missing"),
    });

    await expect(getOrCreateDailyChallenge(DATE)).resolves.toBeDefined();

    expect(insertedEventIds()).toEqual(expectedSelection(eligible));
    expect(logSpy.mock.calls.flat().join(" ")).toContain("[DAILY]");
  });

  it("returns an existing daily_challenges row untouched", async () => {
    const existingRow = {
      date: DATE,
      seed: "42",
      event_ids: ["keep-001", "keep-002", "keep-003", "keep-004", "keep-005"],
    };
    mockDb({ eligible: [], provenTrue: [], existingRow });

    const result = await getOrCreateDailyChallenge(DATE);

    expect(result).toBe(existingRow);
    expect(vi.mocked(dbPool.query)).toHaveBeenCalledTimes(1);
    expect(insertedParams).toBeNull();
  });
});
