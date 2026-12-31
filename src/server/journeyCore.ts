// journeyCore.ts — Historian's Journey server logic (HJ-BUILD-PLAYTHROUGH-START-001)
// Authority: docs/HISTORIANS_JOURNEY_SPEC.md v1 (single source of truth).
//
// Journey reuses Practice mode's single-player session infrastructure (spec §4):
// a journey playthrough creates a mode='practice' sessions row + session_players
// host row + SESSION_CREATED event with the stage's drawn eventIds pinned —
// the exact shape createDailySession produces for its pinned daily set, so the
// existing /practice/[gameId] play UI works unchanged (LOBBY → auto-start).
// journey_playthroughs.session_id is the only link between journey and sessions.
//
// All queries run through the service-role pg pool / transaction client —
// journey tables have no authenticated-write policies by design (score-forgery
// guard), so this module is server-only.

import { randomUUID, randomBytes } from "crypto";
import {
  getTransactionClient,
  type DbTransactionClient,
} from "@/server/sessionCore";
import { appendEvent } from "@/server/eventStore";
import { fetchRandomEventsForSession } from "@/server/events";
import {
  journeyMaxEventAgeYears,
  journeyMinEventYear,
  journeyRoundCount,
  journeyRoundTimerSec,
} from "@/core/journeyRules";

// Identical to the sessionCore-local room-code generator — sessionCore.ts is
// protected-baseline so it cannot gain an export; the LCG is duplicated here
// verbatim to keep room-code space/collision behavior identical across all
// session creators. (Both sites use the same SAVEPOINT retry loop anyway.)
function generateJourneyRoomCode(seed: bigint): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let s = Number(seed % BigInt(2 ** 31))
  let code = ''
  for (let i = 0; i < 6; i++) {
    s = (s * 1664525 + 1013904223) % (2 ** 32)
    code += chars[Math.floor(s / 134217728) % chars.length]
  }
  return code
}

// Same checks as sessionCore-local assertValidDisplayName (protected file —
// cannot import). Trim + non-empty + <= 40 chars.
function assertJourneyDisplayName(displayName: string): string {
  const normalized = displayName.trim();
  if (normalized.length === 0) {
    throw new Error("displayName is required");
  }
  if (normalized.length > 40) {
    throw new Error("displayName must be 40 characters or fewer");
  }
  return normalized;
}

// Practice-mode session defaults reused for journey sessions:
// - round_timer_sec is per-stage via journeyRoundTimerSec below (replaces the
//   former flat 120s = clampRoundTimer(undefined) non-async default).
// - results_auto_advance_sec 90 = RESULTS_AUTO_ADVANCE_DEFAULT / column default.
// - session_deadline_days NULL (async-only field).
const JOURNEY_RESULTS_AUTO_ADVANCE_SEC = 90;
const ROOM_CODE_MAX_ATTEMPTS = 5;

// Stage draw shape (HJ-BUILD-STAGE100-NOAPPROVAL-001): every stage draws its
// events via fetchRandomEventsForSession — the same shared draw
// Compete/Practice/Daily use. The draw SIZE is per-stage since
// HJ-UI-STAGELIST-CONTRAST-ROUNDS-050: journeyRoundCount(stage_number) in
// src/core/journeyRules.ts (single source — 5 rounds through stage 40, then
// +1 every 12 stages, capped at 10; NOT MAX_ROUNDS, which stays the 5-round
// shape Compete/Practice/Daily produce).
// Recency window (single source: src/core/journeyRules.ts): stage N is
// eligible for events from the last N*40 years (stage 1 → 40y, stage 100 →
// 4000y). Implemented as minYear/maxYear on the shared draw function via
// journeyMinEventYear(stage, currentYear), current year computed live at draw
// time.
// No-repeat horizon (Journey-only — NOT shared with Compete/Practice/Daily):
// exclude event IDs shown in this player's last 100 Journey rounds. Each
// journey_playthroughs row stores its drawn set in drawn_event_ids. The
// horizon counts ROUNDS, and playthrough size is now per-stage (5-10), so
// the number of recent playthroughs needed to cover 100 rounds is derived
// per stage at draw time: ceil(100 / journeyRoundCount(stage_number)) —
// 20 playthroughs at 5 rounds each, down to 10 at 10 rounds each. (Stored
// history may mix sizes; rounding up keeps the horizon at >= 100 rounds.)
const JOURNEY_NO_REPEAT_ROUNDS = 100;

// Per-stage round timer, ramp-then-flat — single source is
// journeyRoundTimerSec in src/core/journeyRules.ts (imported above; 300s at
// stage 1 → 30s flat from stage 50). Stored on sessions.round_timer_sec at
// playthrough start; enforcement is the practice play page's existing
// auto-submit-on-expiry (journey sessions are mode='practice' and reuse that
// page unchanged — no client-side code needed).

export type StartJourneyPlaythroughInput = {
  playerId: string;
  stageId: string;
  displayName?: string;
  // Caller's is_anonymous claim, read once by the route layer from its own
  // single auth.getUser() call (spec §0.5 / HJ-BUILD-GUESTGATE-INVESTPLUS-001).
  // Never re-fetch this here — a second sequential GoTrueClient call risks
  // the shared-mutex deadlock the CTO ruling in supabaseBrowser.ts warns about.
  isAnonymous: boolean;
};

export type StartJourneyPlaythroughResult = {
  gameId: string;
  playthroughId: string;
  stageId: string;
  stageNumber: number;
  drawnEventIds: string[];
};

/**
 * Start a Historian's Journey playthrough for `playerId` on `stageId`.
 *
 * Steps (single transaction):
 *   1. Stage must exist. journey_stages.status is not read by gameplay
 *      (HJ-BUILD-REMOVELIVEGATE-008) — every stage row is playable.
 *   2. Unlock rule (spec §2 linear unlock, no skipping): stage 1 is always
 *      unlocked; stage N>1 requires journey_player_progress.status='completed'
 *      on stage N-1.
 *   3. Draw journeyRoundCount(stage_number) event_ids via
 *      fetchRandomEventsForSession — the same draw Compete/Practice/Daily
 *      use — over the stage's absolute recency window:
 *      event_year >= current_year - stage_number * 40, with current_year
 *      computed live. There is NO per-stage approval gate: every
 *      status='validated' event is eligible. Journey-only no-repeat: events
 *      shown in this player's last 100 Journey rounds are excluded, falling
 *      back to allowing repeats if exclusion starves the pool. Fewer than
 *      the stage's round count eligible → throw (never silently short the
 *      round count).
 *   4. Create a practice-shaped session (mode='practice', pinned eventIds).
 *   5. Insert journey_playthroughs (session_id, drawn_event_ids).
 *   6. Upsert journey_player_progress: attempts_count+1, last_played_at=now(),
 *      status 'unlocked' unless already 'completed' (replay preserves it).
 * Returns the new session's game_id for routing into the practice play UI.
 *
 * Throws Error on any guard failure; callers map to HTTP per route convention.
 */
export async function startJourneyPlaythrough(
  input: StartJourneyPlaythroughInput
): Promise<StartJourneyPlaythroughResult> {
  const playerId = input.playerId.trim();
  const stageId = input.stageId.trim();
  if (playerId.length === 0) {
    throw new Error("playerId is required");
  }
  if (stageId.length === 0) {
    throw new Error("stageId is required");
  }

  const client: DbTransactionClient = await getTransactionClient();
  try {
    await client.query("BEGIN");

    // Step 1 — stage exists.
    const stageResult = await client.query<{
      id: string;
      stage_number: number;
    }>(
      `SELECT id, stage_number
       FROM public.journey_stages
       WHERE id = $1
       FOR UPDATE`,
      [stageId]
    );
    if (stageResult.rows.length === 0) {
      throw new Error("Journey stage not found");
    }
    const stage = stageResult.rows[0];

    // Step 2 — linear unlock (spec §2): stage 1 always unlocked; stage N>1
    // requires the prior stage's progress row at status='completed'.
    if (stage.stage_number > 1) {
      const unlockResult = await client.query<{ unlocked: boolean }>(
        `SELECT EXISTS (
           SELECT 1
           FROM public.journey_player_progress jp
           JOIN public.journey_stages ps ON ps.id = jp.stage_id
           WHERE jp.player_id = $1
             AND ps.stage_number = $2
             AND jp.status = 'completed'
         ) AS unlocked`,
        [playerId, stage.stage_number - 1]
      );
      if (!unlockResult.rows[0].unlocked) {
        throw new Error(
          `Journey stage ${stage.stage_number} is locked — complete stage ${stage.stage_number - 1} first`
        );
      }
    }

    // Step 2.5 — guest gate (spec §0.5 / HJ-BUILD-GUESTGATE-INVESTPLUS-001):
    // a guest may play stage 1 fully, but stage 2+ requires a permanent
    // account. isAnonymous is passed in by the route layer's single
    // auth.getUser() read — never re-fetched here (shared-mutex deadlock
    // rule, see StartJourneyPlaythroughInput).
    if (stage.stage_number >= 2 && input.isAnonymous) {
      throw new Error(
        "Journey stage requires a permanent account — convert your guest session first"
      );
    }

    // Resume rule: the LATEST playthrough for this player+stage decides. If it
    // is unfinished and still linked to a session, return that session without
    // creating a second game or incrementing attempts_count. If the latest row
    // is completed, older unfinished rows are deliberately ignored.
    const latestPlaythroughResult = await client.query<{
      id: string;
      session_id: string | null;
      completed_at: Date | null;
      drawn_event_ids: string[];
    }>(
      `SELECT id, session_id, completed_at, drawn_event_ids
       FROM public.journey_playthroughs
       WHERE player_id = $1 AND stage_id = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [playerId, stageId]
    );
    const latestPlaythrough = latestPlaythroughResult.rows[0];
    if (
      latestPlaythrough &&
      latestPlaythrough.completed_at === null &&
      latestPlaythrough.session_id
    ) {
      await client.query("COMMIT");
      return {
        gameId: latestPlaythrough.session_id,
        playthroughId: latestPlaythrough.id,
        stageId,
        stageNumber: stage.stage_number,
        drawnEventIds: latestPlaythrough.drawn_event_ids,
      };
    }

    // Step 3 — draw the stage's event set via fetchRandomEventsForSession,
    // the same shared draw Compete/Practice/Daily use. Since
    // HJ-BUILD-STAGE100-NOAPPROVAL-001 there is no per-stage content approval
    // gate: journey_stage_events is no longer read here — every
    // status='validated' event (the draw function's baseline filter, plus its
    // always-on VALID_CONTINENTS location filter) is eligible, scoped by an
    // ABSOLUTE recency window mapped onto minYear/maxYear:
    //   event_year >= current_year - stage_number * 40.
    // current_year is computed live via new Date().getFullYear() — never
    // snapshotted or cached — so the eligible window drifts forward each
    // calendar year with no code change.
    //
    // No-repeat exclusion — NEW behavior unique to Journey (Compete/Practice/
    // Daily do not exclude previously-shown events; none of the existing
    // fetchRandomEventsForSession call sites in sessionCore.ts pass
    // excludeEventIds). Source of "shown" history:
    // journey_playthroughs.drawn_event_ids — each playthrough row records its
    // own drawn set (journeyRoundCount(stage_number) events for this stage),
    // so the last JOURNEY_NO_REPEAT_ROUNDS rounds are covered by the last
    // noRepeatPlaythroughLimit playthroughs' drawn_event_ids
    // (ceil(100 / roundCount) — larger playthroughs need fewer rows to span
    // the same 100-round horizon; stored history may mix sizes).
    // If exclusion leaves fewer than roundCount eligible events the draw
    // retries WITHOUT exclusion — repeats are allowed rather than failing
    // the draw — and the fallback is logged.
    const currentYear = new Date().getFullYear();
    const minYear = journeyMinEventYear(stage.stage_number, currentYear);
    const maxYear = currentYear;
    // Per-stage session shape — single source journeyRoundCount in
    // src/core/journeyRules.ts (5 through stage 40 → +1/12 stages → max 10).
    // Drives the draw size AND the sessions.total_rounds written below.
    const roundCount = journeyRoundCount(stage.stage_number);
    const noRepeatPlaythroughLimit = Math.ceil(
      JOURNEY_NO_REPEAT_ROUNDS / roundCount
    );

    const recentDrawnResult = await client.query<{ event_id: string }>(
      `SELECT DISTINCT t.event_id::text AS event_id
       FROM (
         SELECT drawn_event_ids
         FROM public.journey_playthroughs
         WHERE player_id = $1
         ORDER BY created_at DESC
         LIMIT $2
       ) recent
       CROSS JOIN LATERAL unnest(recent.drawn_event_ids) AS t(event_id)`,
      [playerId, noRepeatPlaythroughLimit]
    );
    const excludeEventIds = recentDrawnResult.rows.map((r) => r.event_id);

    let drawnEvents = await fetchRandomEventsForSession(roundCount, {
      minYear,
      maxYear,
      excludeEventIds,
    });
    if (drawnEvents.length < roundCount && excludeEventIds.length > 0) {
      console.warn(
        `[journey] no-repeat exclusion left ${drawnEvents.length}/` +
        `${roundCount} eligible events for stage ` +
        `${stage.stage_number} (player ${playerId}) — retrying draw ` +
        `without exclusion`
      );
      drawnEvents = await fetchRandomEventsForSession(roundCount, {
        minYear,
        maxYear,
      });
    }
    if (drawnEvents.length < roundCount) {
      throw new Error(
        `Insufficient content within the recency window for journey ` +
        `stage ${stage.stage_number} (events younger than ` +
        `${journeyMaxEventAgeYears(stage.stage_number)} years ` +
        `required): ${drawnEvents.length} available, ` +
        `${roundCount} required`
      );
    }
    const drawnEventIds = drawnEvents.map((e) => e.id);
    const yearMin = Math.min(...drawnEvents.map((e) => e.year));
    const yearMax = Math.max(...drawnEvents.map((e) => e.year));

    // Step 4 — practice-shaped session (createDailySession shape: pinned
    // eventIds, host session_players row with ready=true so the practice
    // page's LOBBY auto-start path works unchanged).
    const gameId = randomUUID();
    const seed =
      BigInt("0x" + randomBytes(8).toString("hex")) & BigInt("0x7FFFFFFFFFFFFFFF");

    let roomCode = generateJourneyRoomCode(seed);
    let roomCodeInsertSuccess = false;
    for (
      let roomCodeAttempts = 0;
      !roomCodeInsertSuccess && roomCodeAttempts < ROOM_CODE_MAX_ATTEMPTS;
      roomCodeAttempts++
    ) {
      try {
        await client.query(`SAVEPOINT room_code_attempt`);
        await client.query(
          `INSERT INTO sessions (game_id, mode, round_timer_sec, total_rounds, year_min, year_max, results_auto_advance_sec, seed, room_code, scoring_reference_year)
           VALUES ($1, 'practice', $2, $3, $4, $5, $6, $7, $8, EXTRACT(YEAR FROM now())::INT)`,
          [
            gameId,
            journeyRoundTimerSec(stage.stage_number),
            roundCount,
            yearMin,
            yearMax,
            JOURNEY_RESULTS_AUTO_ADVANCE_SEC,
            seed,
            roomCode,
          ]
        );
        await client.query(`RELEASE SAVEPOINT room_code_attempt`);
        roomCodeInsertSuccess = true;
      } catch (err: unknown) {
        await client.query(`ROLLBACK TO SAVEPOINT room_code_attempt`);
        if (roomCodeAttempts + 1 >= ROOM_CODE_MAX_ATTEMPTS) {
          throw new Error("Failed to generate unique room code after 5 attempts");
        }
        const pgErr = err as { code?: string; constraint?: string };
        if (pgErr.code === "23505" && pgErr.constraint === "sessions_room_code_key") {
          roomCode = generateJourneyRoomCode(seed + BigInt(roomCodeAttempts + 1));
        } else {
          throw err;
        }
      }
    }

    const hostAvatarResult = await client.query<{
      display_name: string;
      avatar_url: string;
    }>(
      `SELECT p.display_name, p.avatar_url
       FROM public.profiles p
       WHERE p.id = $1`,
      [playerId]
    );
    const hostProfileName: string | null =
      hostAvatarResult.rows[0]?.display_name ?? null;
    const hostDisplayName =
      hostProfileName && hostProfileName.trim().length > 0
        ? hostProfileName.trim()
        : input.displayName && input.displayName.trim().length > 0
          ? input.displayName.trim()
          : `Player-${playerId.slice(0, 6)}`;
    assertJourneyDisplayName(hostDisplayName);
    let hostAvatarUrl = hostAvatarResult.rows[0]?.avatar_url ?? null;
    if (!hostAvatarUrl) {
      const fallbackResult = await client.query<{ avatar_url: string }>(
        `SELECT COALESCE(firebase_url, image_url) AS avatar_url
         FROM public.avatars WHERE ready = true ORDER BY random() LIMIT 1`
      );
      hostAvatarUrl = fallbackResult.rows[0]?.avatar_url ?? null;
    }
    await client.query(
      `INSERT INTO session_players (game_id, player_id, display_name, joined_at, ready, is_host, avatar_url)
       VALUES ($1, $2, $3, now(), true, true, $4)`,
      [gameId, playerId, hostDisplayName, hostAvatarUrl]
    );

    await appendEvent(client, gameId, "SESSION_CREATED", {
      mode: "practice",
      totalRounds: drawnEventIds.length,
      hostPlayerId: playerId,
      seed: seed.toString(),
      eventIds: drawnEventIds,
    }, null);

    // Step 5 — playthrough row (created_at default now() is the start marker).
    const playthroughResult = await client.query<{ id: string }>(
      `INSERT INTO public.journey_playthroughs (player_id, stage_id, session_id, drawn_event_ids)
       VALUES ($1, $2, $3, $4::uuid[])
       RETURNING id`,
      [playerId, stageId, gameId, drawnEventIds]
    );
    const playthroughId = playthroughResult.rows[0].id;

    // Step 6 — progress upsert. Attempts increment on every start (replay
    // included); a 'completed' status is never downgraded.
    await client.query(
      `INSERT INTO public.journey_player_progress
         (player_id, stage_id, status, attempts_count, last_played_at)
       VALUES ($1, $2, 'unlocked', 1, now())
       ON CONFLICT (player_id, stage_id) DO UPDATE
       SET attempts_count = journey_player_progress.attempts_count + 1,
           last_played_at = now(),
           status = CASE
             WHEN journey_player_progress.status = 'completed' THEN 'completed'
             ELSE 'unlocked'
           END,
           updated_at = now()`,
      [playerId, stageId]
    );

    await client.query("COMMIT");
    return {
      gameId,
      playthroughId,
      stageId,
      stageNumber: stage.stage_number,
      drawnEventIds,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export type CompleteJourneyPlaythroughInput = {
  playerId: string;
  playthroughId: string;
};

export type JourneyBadge = "gold" | "silver" | "bronze" | "completion";

export type CompleteJourneyPlaythroughResult = {
  playthroughId: string;
  stageId: string;
  stageNumber: number;
  accuracyPct: number;
  badgeAwarded: JourneyBadge | null;
  gatePassed: boolean;
  minAccuracyPct: number;
};

// "Better than" ranking for badges (spec §7): Gold > Silver > Bronze >
// Completion > null. Written out explicitly — alphabetical/enum order does
// not match this ranking (bronze < completion alphabetically, for example).
const JOURNEY_BADGE_RANK: Record<JourneyBadge, number> = {
  gold: 4,
  silver: 3,
  bronze: 2,
  completion: 1,
};

function journeyBadgeRank(badge: JourneyBadge | null): number {
  return badge ? JOURNEY_BADGE_RANK[badge] : 0;
}

// Badge thresholds (spec §7, kept from original doc — do not alter). Below
// min_accuracy_pct: no badge, and the stage is not marked completed (spec §6
// — below-threshold attempts are not punitive, just don't unlock the next stage).
function journeyBadgeForAccuracy(
  accuracyPct: number,
  minAccuracyPct: number
): JourneyBadge | null {
  if (accuracyPct >= 100) return "gold";
  if (accuracyPct >= 95) return "silver";
  if (accuracyPct >= 90) return "bronze";
  if (accuracyPct >= minAccuracyPct) return "completion";
  return null;
}

/**
 * Complete a Historian's Journey playthrough for `playerId` on `playthroughId`.
 *
 * Steps (single transaction):
 *   1. Load journey_playthroughs row (FOR UPDATE). Not found → throw. Already
 *      has completed_at → throw (idempotency guard — runs exactly once per
 *      playthrough).
 *   2. Load the linked journey_stages row for min_accuracy_pct/stage_number.
 *   3. Compute overall accuracy the SAME way Practice mode's own results
 *      screen does it (SessionComplete.tsx computePlayerStats: average of
 *      per-round (location_score + time_score) / 2 across round_results) —
 *      scoped to this playthrough's session_id. XP is denormalized straight
 *      from the existing XP engine's ledger (round_results.score, summed —
 *      the same column SessionComplete.tsx sums for its own XP display and
 *      updatePlayerGlobalStats adds into player_global_stats.total_xp), not
 *      recomputed (spec §8: 100% reuse of the existing XP engine).
 *   4. Determine badge per spec §7 thresholds.
 *   5. Update journey_playthroughs with the computed outcome, gated or not.
 *   6. If gated pass: update journey_player_progress — best_accuracy_pct via
 *      GREATEST, best_badge only if strictly better (see journeyBadgeRank),
 *      status='completed', first_completed_at set only if currently NULL. A
 *      below-threshold attempt touches nothing here — no downgrade, no
 *      punitive lockout (spec §6).
 *
 * Throws Error on any guard failure; callers map to HTTP per route convention.
 */
export async function completeJourneyPlaythrough(
  input: CompleteJourneyPlaythroughInput
): Promise<CompleteJourneyPlaythroughResult> {
  const playerId = input.playerId.trim();
  const playthroughId = input.playthroughId.trim();
  if (playerId.length === 0) {
    throw new Error("playerId is required");
  }
  if (playthroughId.length === 0) {
    throw new Error("playthroughId is required");
  }

  const client: DbTransactionClient = await getTransactionClient();
  try {
    await client.query("BEGIN");

    // Step 1 — playthrough must exist, belong to this player, and not
    // already be completed (idempotency: this function runs exactly once
    // per playthrough).
    const playthroughResult = await client.query<{
      id: string;
      stage_id: string;
      session_id: string | null;
      completed_at: Date | null;
    }>(
      `SELECT id, stage_id, session_id, completed_at
       FROM public.journey_playthroughs
       WHERE id = $1 AND player_id = $2
       FOR UPDATE`,
      [playthroughId, playerId]
    );
    if (playthroughResult.rows.length === 0) {
      throw new Error("Journey playthrough not found");
    }
    const playthrough = playthroughResult.rows[0];
    if (playthrough.completed_at !== null) {
      throw new Error("Journey playthrough already completed");
    }
    if (!playthrough.session_id) {
      throw new Error("Journey playthrough has no linked session");
    }

    // Step 2 — linked stage's gate threshold.
    const stageResult = await client.query<{
      id: string;
      stage_number: number;
      min_accuracy_pct: string;
    }>(
      `SELECT id, stage_number, min_accuracy_pct
       FROM public.journey_stages
       WHERE id = $1
       FOR UPDATE`,
      [playthrough.stage_id]
    );
    if (stageResult.rows.length === 0) {
      throw new Error("Journey stage not found");
    }
    const stage = stageResult.rows[0];
    const minAccuracyPct = Number(stage.min_accuracy_pct);

    // Step 3 — overall accuracy + XP, both derived from round_results for
    // this playthrough's session (see function doc above for the exact
    // Practice-mode source each mirrors).
    const scoreResult = await client.query<{
      round_count: number;
      avg_accuracy: string | null;
      total_xp: number;
    }>(
      `SELECT
         COUNT(*)::int AS round_count,
         AVG((location_score + time_score) / 2.0) AS avg_accuracy,
         COALESCE(SUM(score), 0)::int AS total_xp
       FROM round_results
       WHERE game_id = $1`,
      [playthrough.session_id]
    );
    const scoreRow = scoreResult.rows[0];
    if (scoreRow.round_count === 0 || scoreRow.avg_accuracy === null) {
      throw new Error("No round results found for journey playthrough");
    }
    const accuracyPct = Number(scoreRow.avg_accuracy);
    const xpAwarded = scoreRow.total_xp;

    // Step 4 — badge per spec §7 thresholds.
    const badgeAwarded = journeyBadgeForAccuracy(accuracyPct, minAccuracyPct);
    const gatePassed = badgeAwarded !== null;

    // Step 5 — playthrough row records the outcome regardless of gate result.
    await client.query(
      `UPDATE public.journey_playthroughs
       SET accuracy_pct = $2, badge_awarded = $3, xp_awarded = $4, completed_at = now()
       WHERE id = $1`,
      [playthroughId, accuracyPct, badgeAwarded, xpAwarded]
    );

    // Step 6 — progress upsert, gated pass only (spec §6: below-threshold
    // attempts never downgrade an existing 'completed' status or best_*).
    if (gatePassed) {
      const progressResult = await client.query<{
        best_accuracy_pct: string | null;
        best_badge: JourneyBadge | null;
      }>(
        `SELECT best_accuracy_pct, best_badge
         FROM public.journey_player_progress
         WHERE player_id = $1 AND stage_id = $2
         FOR UPDATE`,
        [playerId, playthrough.stage_id]
      );
      if (progressResult.rows.length === 0) {
        throw new Error("Journey progress record not found");
      }
      const progress = progressResult.rows[0];
      const existingBestAccuracy =
        progress.best_accuracy_pct !== null ? Number(progress.best_accuracy_pct) : 0;
      const newBestAccuracy = Math.max(existingBestAccuracy, accuracyPct);
      const newBestBadge =
        journeyBadgeRank(badgeAwarded) > journeyBadgeRank(progress.best_badge)
          ? badgeAwarded
          : progress.best_badge;

      await client.query(
        `UPDATE public.journey_player_progress
         SET best_accuracy_pct = $3,
             best_badge = $4,
             status = 'completed',
             first_completed_at = COALESCE(first_completed_at, now()),
             updated_at = now()
         WHERE player_id = $1 AND stage_id = $2`,
        [playerId, playthrough.stage_id, newBestAccuracy, newBestBadge]
      );
    }

    await client.query("COMMIT");
    return {
      playthroughId,
      stageId: playthrough.stage_id,
      stageNumber: stage.stage_number,
      accuracyPct,
      badgeAwarded,
      gatePassed,
      minAccuracyPct,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
