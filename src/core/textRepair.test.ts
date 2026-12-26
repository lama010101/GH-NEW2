// EDQ-REPAIR-CLEAREDTEXT-1226-1013
// Unit tests for pure text-repair proposal rules.

import { describe, expect, it } from "vitest";
import {
  TEXT_REPAIR_APPLIED_BY,
  TEXT_REPAIR_RUN_ID,
  applyTextRepairProposal,
  buildTextRepairLogEntry,
  isPureCharacterCorruptionFix,
  validateTextRepairProposal,
  type StoredTextRepairEvent,
  type TextRepairProposal,
} from "./textRepair";

const STORE = {
  http: "https://example.org/fact",
  britannica: "https://britannica.com/fact",
};

function proposal(overrides: Partial<TextRepairProposal> = {}): TextRepairProposal {
  return {
    event_id: "123e4567-e89b-42d3-a456-426614174000",
    edits: [
      {
        field: "description",
        find: "the first powered flight",
        replace: "the first sustained powered flight",
        reason: "The powered-flight claim needs the sustained qualifier.",
        sources: [
          { url: STORE.http, quote: "the first sustained powered flight" },
          { url: STORE.britannica, quote: "first sustained powered airplane flight" },
        ],
      },
    ],
    ...overrides,
  };
}

const stored: StoredTextRepairEvent = {
  id: "123e4567-e89b-42d3-a456-426614174000",
  title: "Wright brothers flight",
  description: "Kitty Hawk saw the first powered flight.",
  event_year: 1903,
  status: "validated",
  retired_at: null,
  reliability: 97,
};

describe("validateTextRepairProposal", () => {
  it("accepts a minimal title/description edit with two independent sources", () => {
    expect(validateTextRepairProposal(proposal(), stored)).toEqual([]);
  });

  it("rejects fields outside title and description", () => {
    const bad = proposal({
      edits: [{ ...proposal().edits[0], field: "event_year" as never }],
    });
    expect(validateTextRepairProposal(bad, stored)).toContain("edit[0].field: only title and description may change");
  });

  it("requires find to occur exactly once in the current stored field", () => {
    const missing = proposal();
    missing.edits[0].find = "not present";
    expect(validateTextRepairProposal(missing, stored)).toContain("edit[0].find: must occur exactly once in stored description");
    const repeated = proposal();
    repeated.edits[0].find = "t";
    expect(validateTextRepairProposal(repeated, stored)).toContain("edit[0].find: must occur exactly once in stored description");
  });

  it("rejects factual edits without two independent non-Wikimedia domains", () => {
    const one = proposal();
    one.edits[0].sources = one.edits[0].sources.slice(0, 1);
    expect(validateTextRepairProposal(one, stored)).toContain("edit[0].sources: factual edits require at least 2 sources");
    const wikiFamily = proposal();
    wikiFamily.edits[0].sources = [
      { url: "https://en.wikipedia.org/wiki/example", quote: "encyclopedia evidence" },
      { url: "https://www.wikidata.org/wiki/Q1", quote: "wikidata evidence" },
    ];
    expect(validateTextRepairProposal(wikiFamily, stored)).toContain("edit[0].sources: factual edits require at least 2 independent domains");
  });

  it("rejects quotes over 25 words and legacy era edit text", () => {
    const longQuote = proposal();
    longQuote.edits[0].sources[0].quote = Array.from({ length: 26 }, (_, i) => `w${i}`).join(" ");
    expect(validateTextRepairProposal(longQuote, stored)).toContain("edit[0].sources[0].quote: must be at most 25 words");
    const bc = proposal();
    bc.edits[0].replace = "in 44 BC";
    expect(validateTextRepairProposal(bc, stored)).toContain("edit[0]: legacy era notation is not allowed");
  });

  it("enforces the 200 character changed-text budget", () => {
    const big = proposal();
    big.edits[0].find = "Kitty Hawk saw the first powered flight.";
    big.edits[0].replace = `Kitty Hawk saw the first sustained powered flight.${"x".repeat(180)}`;
    expect(validateTextRepairProposal(big, stored)).toContain("event: total changed text exceeds 200 characters");
  });

  it("allows pure dash, accent, apostrophe, and mojibake correction without sources", () => {
    expect(isPureCharacterCorruptionFix("cafÃ©", "café")).toBe(true);
    expect(isPureCharacterCorruptionFix("â€™", "'")).toBe(true);
    expect(isPureCharacterCorruptionFix("â€“", "–")).toBe(true);
    expect(isPureCharacterCorruptionFix("first", "1st")).toBe(false);
    expect(isPureCharacterCorruptionFix("Tibet This", "Tibet. This")).toBe(true);
    const corruption: TextRepairProposal = {
      event_id: stored.id,
      edits: [{ field: "title", find: "Wright brothers flight", replace: "Wright brothers’ flight", reason: "apostrophe correction", sources: [] }],
    };
    expect(validateTextRepairProposal(corruption, stored)).toEqual([]);
  });
});

describe("applyTextRepairProposal", () => {
  it("applies only the exact title/description replacements", () => {
    const p = proposal();
    const after = applyTextRepairProposal(stored, p);
    expect(after.title).toBe(stored.title);
    expect(after.description).toBe("Kitty Hawk saw the first sustained powered flight.");
    expect(after.event_year).toBe(stored.event_year);
  });
});

describe("buildTextRepairLogEntry", () => {
  it("uses the corrections-cli log shape and carries enough state for revert", () => {
    const afterFacts = applyTextRepairProposal(stored, proposal());
    const entry = buildTextRepairLogEntry(stored, afterFacts);
    expect(entry.run_id).toBe(TEXT_REPAIR_RUN_ID);
    expect(entry.action).toBe("applied");
    expect(entry.check_id).toBeNull();
    expect(entry.applied_by).toBe(TEXT_REPAIR_APPLIED_BY);
    expect(entry.before).toEqual({
      title: stored.title,
      description: stored.description,
      event_year: stored.event_year,
      status: stored.status,
      retired_at: stored.retired_at,
    });
    expect(entry.after).toEqual({
      title: afterFacts.title,
      description: afterFacts.description,
      event_year: afterFacts.event_year,
      status: stored.status,
      retired_at: stored.retired_at,
    });

    const reverted = {
      title: entry.before.title,
      description: entry.before.description,
      event_year: entry.before.event_year,
      status: entry.before.status,
      retired_at: entry.before.retired_at,
    };
    expect(reverted).toEqual({
      title: stored.title,
      description: stored.description,
      event_year: stored.event_year,
      status: stored.status,
      retired_at: stored.retired_at,
    });
  });
});
