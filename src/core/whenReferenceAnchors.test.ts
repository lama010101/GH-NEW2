import { describe, expect, it } from "vitest";
import { mergeWithDeterministicAnchors } from "./hintAnchors";
import { claimsFromNarration } from "./panelJudge";
import { pickWhenReferenceAnchors, REFERENCE_ANCHORS } from "./whenReferenceAnchors";

const yearOf = (name: string) => REFERENCE_ANCHORS.find((a) => a.name === name)!.year;

describe("when reference anchors", () => {
  it("builds tiers 2 and 4 from the list with exact distances", () => {
    for (const year of [1969, 1633, 2024]) {
      const picked = pickWhenReferenceAnchors({ year, title: "Harbor festival", seed: "c1" });
      expect(picked.map((h) => h.tier)).toEqual([2, 4]);
      for (const h of picked) {
        expect(h.metadata?.years).toBe(Math.abs(year - yearOf(h.content)));
        expect(h.metadata?.years).toBeGreaterThanOrEqual(1);
      }
    }
  });
  it("handles negative years, giving a lone anchor to tier 4", () => {
    const picked = pickWhenReferenceAnchors({ year: -46, title: "Harbor festival" });
    expect(picked).toEqual([
      { tier: 4, type: "when", content: "Assassination of Julius Caesar", metadata: { years: 2, source: "code_anchor" } },
    ]);
  });
  it("keeps the preferred windows and is deterministic", () => {
    const input = { year: 1969, title: "Harbor festival", seed: "c1" };
    const [two, four] = pickWhenReferenceAnchors(input);
    expect(two!.metadata?.years).toBeGreaterThanOrEqual(10);
    expect(two!.metadata?.years).toBeLessThanOrEqual(30);
    expect(four!.metadata?.years).toBeLessThanOrEqual(5);
    expect(pickWhenReferenceAnchors(input)).toEqual([two, four]);
  });
  it("never uses distance 0, for every listed year", () => {
    for (const { year } of REFERENCE_ANCHORS) {
      for (const h of pickWhenReferenceAnchors({ year })) expect(h.metadata?.years).not.toBe(0);
    }
  });
  it("returns nothing for an old year with no anchor in reach", () => {
    expect(pickWhenReferenceAnchors({ year: -10000 })).toEqual([]);
  });
  it("skips anchors about the same subject", () => {
    for (let i = 0; i < 40; i += 1) {
      const names = pickWhenReferenceAnchors({ year: 1963, title: "Life beside the Berlin Wall", seed: `s${i}` }).map((h) => h.content);
      expect(names).not.toContain("Berlin Wall built");
    }
  });
  it("drops model text for When tiers 2/4 and keeps code anchors out of panel claims", () => {
    const merged = mergeWithDeterministicAnchors(
      [{ tier: 2, type: "when", content: "On December 7, 1941", metadata: null }],
      { year: 1941, title: "Harbor attack" }
    );
    expect(merged.some((h) => h.content.includes("1941") && h.tier === 2)).toBe(false);
    const claims = claimsFromNarration("", merged).map((c) => c.id);
    expect(claims).not.toContain("h-when-2");
    expect(claims).not.toContain("h-when-4");
  });
});
