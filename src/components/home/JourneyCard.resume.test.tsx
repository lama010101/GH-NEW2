import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { JourneyCard } from "./JourneyCard";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  routerPush: vi.fn(),
}));

vi.mock("@/core/supabaseBrowser", () => ({
  supabaseBrowser: { from: mocks.from },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.routerPush, replace: vi.fn() }),
}));

vi.mock("@/hooks/useIdentity", () => ({
  useIdentity: () => ({
    state: { status: "ready", isAnonymous: false },
  }),
}));

vi.mock("@/app/journey/_components/GuestConversionModal", () => ({
  GuestConversionModal: () => null,
}));

vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => {
    const messages: Record<string, string> = {
      "journey.title": "Your Journey",
      "journey.subtitle": "How far can you time travel?",
      "journey.stage_label": "Stage {number}",
      "journey.stage_default_title": "Stage {number}",
      "journey.rounds": "{count} rounds",
      "journey.resume_attempt": "Resume attempt",
      "journey.result_play_stage": "Play stage {number}",
      "journey.result_journey_complete_title": "Journey complete",
      "journey.result_journey_complete_body": "You finished every stage.",
      "journey.load_error": "Journey failed to load",
      "home.journey_start": "Start your journey",
      "home.journey_up_next": "Up next",
      "home.journey_pass_chip": "Pass at {pct}%",
      "home.journey_difficulty_chip": "Difficulty {rating}/10",
      "home.journey_view": "View journey",
      "home.round_of": "Round {current} of {total}",
      "common.loading": "Loading",
    };
    return (key: string, values?: Record<string, string | number>) => {
      const fullKey = namespace ? `${namespace}.${key}` : key;
      const template = messages[fullKey] ?? fullKey;
      return template.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? `{${name}}`));
    };
  },
}));

const stageRow = {
  id: "stage-1",
  stage_number: 1,
  title: "First stage",
  theme: "Modern era",
  learning_objective: null,
  difficulty_rating: 1,
  min_accuracy_pct: 50,
  pool_size: 5,
  status: "live",
};

function resolved<T>(data: T) {
  return Promise.resolve({ data, error: null });
}

function installSupabaseMock(playthroughRows: unknown[]) {
  mocks.from.mockImplementation((table: string) => {
    if (table === "journey_stages") {
      return {
        select: () => ({
          order: () => resolved([stageRow]),
        }),
      };
    }
    if (table === "journey_player_progress") {
      return {
        select: () => ({
          eq: () => resolved([]),
        }),
      };
    }
    if (table === "journey_playthroughs") {
      const chain = {
        eq: () => chain,
        order: () => chain,
        limit: () => resolved(playthroughRows),
      };
      return { select: () => chain };
    }
    throw new Error(`unexpected table ${table}`);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  installSupabaseMock([
    {
      id: "pt-db",
      stage_id: "stage-1",
      session_id: "game-db",
      completed_at: null,
      created_at: "2026-12-31T00:00:00Z",
    },
  ]);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      status: "ROUND_ACTIVE",
      currentRoundIndex: 1,
      config: { totalRounds: 5 },
    }),
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("JourneyCard DB-backed resume (UX-FIX-JOURNEYRESUME-1231-001)", () => {
  it("card with a DB resume row, empty sessionStorage and 0 completed stages shows Resume", async () => {
    expect(window.sessionStorage.length).toBe(0);

    render(<JourneyCard playerId="player-1" />);

    const initialButton = await screen.findByRole("button");
    expect(initialButton).toBeDisabled();

    await waitFor(() => {
      expect(screen.getByRole("button")).toHaveTextContent("Resume attempt");
    });
    expect(screen.getByRole("button")).not.toBeDisabled();
    expect(screen.getByText("Round 2 of 5")).toBeInTheDocument();
    expect(mocks.from).toHaveBeenCalledWith("journey_playthroughs");
  });
});
