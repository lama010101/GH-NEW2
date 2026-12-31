"use client";

// DB-backed Journey resume lookup (UX-FIX-JOURNEYRESUME-1231-001). The latest
// journey_playthroughs row for the CURRENT stage is authoritative. In
// particular the query must not filter completed_at in SQL: filtering there
// would skip a completed latest row and incorrectly resurrect an older
// unfinished attempt.
import { supabaseBrowser } from "@/core/supabaseBrowser";

export type JourneyResumeState = {
  stageId: string;
  playthroughId: string;
  gameId: string;
  sessionStatus: string;
  roundIndex: number;
  totalRounds: number;
};

export async function fetchJourneyResumeState(
  playerId: string,
  stageId: string
): Promise<JourneyResumeState | null> {
  const { data, error } = await supabaseBrowser
    .from("journey_playthroughs")
    .select("id,stage_id,session_id,completed_at,created_at")
    .eq("player_id", playerId)
    .eq("stage_id", stageId)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw error;

  const row = (data?.[0] ?? null) as {
    id?: string;
    stage_id?: string;
    session_id?: string | null;
    completed_at?: string | null;
  } | null;
  if (!row?.id || !row.stage_id || !row.session_id || row.completed_at !== null) {
    return null;
  }

  try {
    const res = await fetch(
      `/api/compete/${row.session_id}?playerId=${playerId}`,
      { cache: "no-store" }
    );
    if (!res.ok) return null;
    const snap = (await res.json()) as {
      status?: string;
      currentRoundIndex?: number;
      config?: { totalRounds?: number };
    };
    return {
      stageId: row.stage_id,
      playthroughId: row.id,
      gameId: row.session_id,
      sessionStatus: typeof snap.status === "string" ? snap.status : "",
      roundIndex: typeof snap.currentRoundIndex === "number" ? snap.currentRoundIndex : 0,
      totalRounds: typeof snap.config?.totalRounds === "number" ? snap.config.totalRounds : 0,
    };
  } catch {
    return null;
  }
}
