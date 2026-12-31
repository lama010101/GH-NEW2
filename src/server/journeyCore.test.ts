import { describe, it, expect, vi, beforeEach } from "vitest";

// HJ-T19 (spec §13 / HJ-BUILD-GUESTGATE-INVESTPLUS-001): an anonymous caller
// whose journey_player_progress already shows stage 2 unlocked must still be
// rejected by startJourneyPlaythrough for stage 2 — the guest gate applies
// even when the ordinary linear-unlock check would otherwise allow the start.

const mockFns = vi.hoisted(() => ({
  getTransactionClient: vi.fn(),
  appendEvent: vi.fn(),
  fetchRandomEventsForSession: vi.fn(),
}));

vi.mock("@/server/sessionCore", () => ({
  getTransactionClient: mockFns.getTransactionClient,
}));

vi.mock("@/server/eventStore", () => ({
  appendEvent: mockFns.appendEvent,
}));

vi.mock("@/server/events", () => ({
  fetchRandomEventsForSession: mockFns.fetchRandomEventsForSession,
}));

type MockStageRow = {
  id: string;
  stage_number: number;
  status: string;
};

function createMockClient(opts: { stage: MockStageRow; unlocked: boolean }) {
  const calls: { sql: string; params?: unknown[] }[] = [];
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });

    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
      return { rows: [] };
    }
    if (sql.includes("FROM public.journey_stages") && sql.includes("FOR UPDATE")) {
      return { rows: [opts.stage] };
    }
    if (sql.includes("jp.status = 'completed'")) {
      return { rows: [{ unlocked: opts.unlocked }] };
    }
    if (sql.includes("FROM public.journey_playthroughs")) {
      // No prior drawn-event history — reaching this proves the guest gate
      // did NOT fire, since Step 3 (draw) runs strictly after it.
      return { rows: [] };
    }
    throw new Error(`Unexpected query reached: ${sql}`);
  });
  return { query, release: vi.fn(), calls };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("startJourneyPlaythrough — guest gate (HJ-T19)", () => {
  it("rejects an anonymous caller starting stage 2 even when stage 2 is already unlocked", async () => {
    const client = createMockClient({
      stage: { id: "stage-2", stage_number: 2, status: "live" },
      unlocked: true,
    });
    mockFns.getTransactionClient.mockResolvedValue(client);
    mockFns.fetchRandomEventsForSession.mockResolvedValue([]);

    const { startJourneyPlaythrough } = await import("./journeyCore");

    await expect(
      startJourneyPlaythrough({
        playerId: "guest-player-id",
        stageId: "stage-2",
        isAnonymous: true,
      })
    ).rejects.toThrow(
      "Journey stage requires a permanent account — convert your guest session first"
    );

    expect(client.query).toHaveBeenCalledWith("ROLLBACK");
    expect(client.calls.some((c) => c.sql.includes("journey_stage_events"))).toBe(false);
    expect(mockFns.fetchRandomEventsForSession).not.toHaveBeenCalled();
  });

  it("does not gate a permanent-account caller starting stage 2", async () => {
    const client = createMockClient({
      stage: { id: "stage-2", stage_number: 2, status: "live" },
      unlocked: true,
    });
    mockFns.getTransactionClient.mockResolvedValue(client);
    mockFns.fetchRandomEventsForSession.mockResolvedValue([]);

    const { startJourneyPlaythrough } = await import("./journeyCore");

    // Reaches the draw (mocked to return zero events) instead of the
    // guest-gate error — proves the gate is conditioned on isAnonymous.
    await expect(
      startJourneyPlaythrough({
        playerId: "permanent-player-id",
        stageId: "stage-2",
        isAnonymous: false,
      })
    ).rejects.toThrow(/Insufficient content within the recency window/);
  });

  it("does not gate an anonymous caller starting stage 1", async () => {
    const client = createMockClient({
      stage: { id: "stage-1", stage_number: 1, status: "live" },
      unlocked: true,
    });
    mockFns.getTransactionClient.mockResolvedValue(client);
    mockFns.fetchRandomEventsForSession.mockResolvedValue([]);

    const { startJourneyPlaythrough } = await import("./journeyCore");

    await expect(
      startJourneyPlaythrough({
        playerId: "guest-player-id",
        stageId: "stage-1",
        isAnonymous: true,
      })
    ).rejects.toThrow(/Insufficient content within the recency window/);
  });
});

describe("startJourneyPlaythrough — stage status not a gameplay gate (HJ-BUILD-REMOVELIVEGATE-008)", () => {
  it("starts a stage with status 'draft' (reaches the event draw)", async () => {
    const client = createMockClient({
      stage: { id: "stage-1", stage_number: 1, status: "draft" },
      unlocked: true,
    });
    mockFns.getTransactionClient.mockResolvedValue(client);
    mockFns.fetchRandomEventsForSession.mockResolvedValue([]);

    const { startJourneyPlaythrough } = await import("./journeyCore");

    // Reaching the draw (mocked to return zero events → the insufficient-
    // content error) proves the 'draft' status did not reject the start —
    // the old status='live' gate would have thrown "is not live" first.
    await expect(
      startJourneyPlaythrough({
        playerId: "permanent-player-id",
        stageId: "stage-1",
        isAnonymous: false,
      })
    ).rejects.toThrow(/Insufficient content within the recency window/);

    expect(mockFns.fetchRandomEventsForSession).toHaveBeenCalled();
  });
});

type MockPlaythroughRow = {
  id: string;
  session_id: string | null;
  completed_at: Date | null;
  drawn_event_ids: string[];
};

function createResumeMockClient(opts: {
  stage: MockStageRow;
  latestPlaythrough: MockPlaythroughRow | null;
}) {
  const calls: { sql: string; params?: unknown[] }[] = [];
  const inserts: string[] = [];
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });

    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
      return { rows: [] };
    }
    if (
      sql.includes("FROM public.journey_stages") &&
      sql.includes("FOR UPDATE") &&
      !sql.includes("journey_playthroughs")
    ) {
      return { rows: [opts.stage] };
    }
    if (
      sql.includes("FROM public.journey_playthroughs") &&
      sql.includes("stage_id = $2") &&
      sql.includes("ORDER BY created_at DESC") &&
      sql.includes("LIMIT 1")
    ) {
      return { rows: opts.latestPlaythrough ? [opts.latestPlaythrough] : [] };
    }
    if (
      sql.includes("FROM public.journey_playthroughs") &&
      sql.includes("unnest(recent.drawn_event_ids)")
    ) {
      return { rows: [] };
    }
    if (sql === "SAVEPOINT room_code_attempt" || sql === "RELEASE SAVEPOINT room_code_attempt" || sql === "ROLLBACK TO SAVEPOINT room_code_attempt") {
      return { rows: [] };
    }
    if (sql.includes("INSERT INTO sessions")) {
      inserts.push("sessions");
      return { rows: [] };
    }
    if (sql.includes("FROM public.profiles")) {
      return { rows: [{ display_name: "Tester", avatar_url: "avatar-url" }] };
    }
    if (sql.includes("INSERT INTO session_players")) {
      inserts.push("session_players");
      return { rows: [] };
    }
    if (sql.includes("INSERT INTO public.journey_playthroughs")) {
      inserts.push("journey_playthroughs");
      return { rows: [{ id: "pt-new" }] };
    }
    if (sql.includes("INSERT INTO public.journey_player_progress")) {
      inserts.push("journey_player_progress");
      return { rows: [] };
    }
    throw new Error(`Unexpected query reached: ${sql}`);
  });
  return { query, release: vi.fn(), calls, inserts };
}

function mockStageDraw() {
  mockFns.fetchRandomEventsForSession.mockResolvedValue([
    { id: "event-1", year: 2001 },
    { id: "event-2", year: 2002 },
    { id: "event-3", year: 2003 },
    { id: "event-4", year: 2004 },
    { id: "event-5", year: 2005 },
  ]);
}

describe("startJourneyPlaythrough — unfinished playthrough resume (UX-FIX-JOURNEYRESUME-1231-001)", () => {
  it("second start on the same unfinished stage returns the same gameId and inserts nothing", async () => {
    const existingDraw = ["event-1", "event-2", "event-3", "event-4", "event-5"];
    const client = createResumeMockClient({
      stage: { id: "stage-1", stage_number: 1, status: "live" },
      latestPlaythrough: {
        id: "pt-existing",
        session_id: "game-existing",
        completed_at: null,
        drawn_event_ids: existingDraw,
      },
    });
    mockFns.getTransactionClient.mockResolvedValue(client);
    mockStageDraw();

    const { startJourneyPlaythrough } = await import("./journeyCore");
    const result = await startJourneyPlaythrough({
      playerId: "player-1",
      stageId: "stage-1",
      isAnonymous: true,
    });

    expect(result).toEqual({
      gameId: "game-existing",
      playthroughId: "pt-existing",
      stageId: "stage-1",
      stageNumber: 1,
      drawnEventIds: existingDraw,
    });
    expect(client.inserts).toEqual([]);
    expect(mockFns.fetchRandomEventsForSession).not.toHaveBeenCalled();
    expect(mockFns.appendEvent).not.toHaveBeenCalled();
    expect(client.query).toHaveBeenCalledWith("COMMIT");
  });

  it("start after the latest playthrough is completed creates a new one", async () => {
    const client = createResumeMockClient({
      stage: { id: "stage-1", stage_number: 1, status: "live" },
      latestPlaythrough: {
        id: "pt-completed",
        session_id: "game-completed",
        completed_at: new Date("2026-12-30T00:00:00Z"),
        drawn_event_ids: ["event-old"],
      },
    });
    mockFns.getTransactionClient.mockResolvedValue(client);
    mockStageDraw();

    const { startJourneyPlaythrough } = await import("./journeyCore");
    const result = await startJourneyPlaythrough({
      playerId: "player-1",
      stageId: "stage-1",
      isAnonymous: true,
    });

    expect(result.playthroughId).toBe("pt-new");
    expect(result.gameId).not.toBe("game-completed");
    expect(client.inserts).toEqual([
      "sessions",
      "session_players",
      "journey_playthroughs",
      "journey_player_progress",
    ]);
    expect(mockFns.fetchRandomEventsForSession).toHaveBeenCalled();
  });
});
