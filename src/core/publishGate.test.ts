import { describe, expect, it } from "vitest";
import { evaluatePublishGate, eventSlugFor } from "./publishGate";

const hints = Array.from({ length: 5 }).flatMap((_, i) => [
  { tier: i + 1, type: "when" as const, content: `when ${i + 1}`, metadata: i === 1 || i === 3 ? { years: 3 } : null },
  { tier: i + 1, type: "where" as const, content: `where ${i + 1}`, metadata: null },
]);
const verification = { verdict: "TRUE" as const, title_ok: true, year_ok: true, place_ok: true, n_sources: 2, independent_families: 2, sources: [], corrected: null };
const base = { status: "checked", factsLocked: true, panelPassed: true, negativeControlsClean: true, imageVariantCount: 2, chronoClean: true, imageHeld: false, hints, eventYear: 1969, verification };

describe("publishGate", () => {
  it("would publish only a fully gated TRUE candidate with computable reliability", () => {
    const result = evaluatePublishGate(base);
    expect(result.wouldPublish).toBe(true);
    expect(result.reliability).toBe(95);
  });
  it("blocks non-TRUE blind verification", () => {
    const result = evaluatePublishGate({ ...base, verification: { ...verification, verdict: "WRONG_YEAR" as const, year_ok: false } });
    expect(result.wouldPublish).toBe(false);
    expect(result.reasons).toContain("blind_verdict_WRONG_YEAR_not_TRUE");
  });
  it("blocks missing facts lock, panel, chrono, images or held state", () => {
    const result = evaluatePublishGate({ ...base, factsLocked: false, panelPassed: false, chronoClean: false, imageVariantCount: 1, imageHeld: true });
    expect(result.wouldPublish).toBe(false);
    expect(result.reasons).toEqual(expect.arrayContaining(["facts_not_locked","panel_not_passed","image_variants_1_below_2","image_held","chrono_not_clean"]));
  });
  it("blocks fewer than two independent verification families", () => {
    const result = evaluatePublishGate({ ...base, verification: { ...verification, independent_families: 1 } });
    expect(result.wouldPublish).toBe(false);
    expect(result.reasons).toContain("blind_families_1_below_2");
  });
  it("blocks When tiers 2/4 without a distance of at least 1", () => {
    for (const metadata of [null, { years: 0 }]) {
      const bad = hints.map((h) => (h.type === "when" && h.tier === 4 ? { ...h, metadata } : h));
      const result = evaluatePublishGate({ ...base, hints: bad });
      expect(result.wouldPublish).toBe(false);
      expect(result.reasons).toContain("hint_when_4_missing_years");
    }
  });
  it("blocks a When clue that states the event year, including negative years", () => {
    for (const [eventYear, content] of [[1969, "signage with 1969 date"], [-44, "coins struck in year 44"]] as const) {
      const bad = hints.map((h) => (h.type === "when" && h.tier === 5 ? { ...h, content } : h));
      const result = evaluatePublishGate({ ...base, eventYear, hints: bad });
      expect(result.reasons).toContain("hint_when_5_contains_event_year");
    }
  });
  it("blocks a When clue that spells a year in words", () => {
    for (const content of ["banners for nineteen sixty-nine", "a two thousand and five calendar"]) {
      const bad = hints.map((h) => (h.type === "when" && h.tier === 5 ? { ...h, content } : h));
      expect(evaluatePublishGate({ ...base, hints: bad }).reasons).toContain("hint_when_5_contains_spelled_year");
    }
    const millennium = hints.map((h) => (h.type === "when" && h.tier === 5 ? { ...h, content: "around two thousand" } : h));
    expect(evaluatePublishGate({ ...base, eventYear: 2000, hints: millennium }).reasons).toContain("hint_when_5_contains_spelled_year");
    const fine = hints.map((h) => (h.type === "when" && h.tier === 5 ? { ...h, content: "two thousand people in wool coats" } : h));
    expect(evaluatePublishGate({ ...base, hints: fine }).wouldPublish).toBe(true);
  });
  it("builds signed-year slugs", () => {
    expect(eventSlugFor("Moon landing", 1969)).toBe("moon-landing-1969");
    expect(eventSlugFor("Assassination of Julius Caesar", -44)).toBe("assassination-of-julius-caesar-minus44");
  });
});
