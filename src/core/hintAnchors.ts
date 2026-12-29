// EDQ-BUILD-NEWEVENTPIPE-1210-973 — deterministic low-tier hint anchors.
// Pure module: no I/O.

import { centuryLabel, decadeLabel, type CandidateHint } from "./narrationGrounding";
import { pickWhenReferenceAnchors } from "./whenReferenceAnchors";

export function deterministicAnchorHints(input: {
  year: number;
  continent?: string | null;
  locationName?: string | null;
  country?: string | null;
}): CandidateHint[] {
  const where1 = input.continent?.trim() || "unknown continent";
  const where3 = input.locationName?.trim() || input.country?.trim() || input.continent?.trim() || "the surrounding region";
  return [
    { tier: 1, type: "when", content: centuryLabel(input.year), metadata: null },
    { tier: 1, type: "where", content: where1, metadata: null },
    { tier: 3, type: "when", content: decadeLabel(input.year), metadata: null },
    { tier: 3, type: "where", content: where3, metadata: null },
  ];
}

/** Replace tier 1/3 rows and When tiers 2/4 with code-built anchors; retain evidence-checked model rows. */
export function mergeWithDeterministicAnchors(
  generated: readonly CandidateHint[],
  input: {
    year: number; continent?: string | null; locationName?: string | null; country?: string | null;
    title?: string | null; description?: string | null; seed?: string | null;
  }
): CandidateHint[] {
  const anchors = [...deterministicAnchorHints(input), ...pickWhenReferenceAnchors(input)];
  const anchorKeys = new Set(anchors.map((h) => `${h.type}:${h.tier}`));
  // Model text is never accepted for When tiers 2/4, even when no code anchor fits (the gate then blocks).
  const retained = generated.filter(
    (h) => !anchorKeys.has(`${h.type}:${h.tier}`) && !(h.type === "when" && (h.tier === 2 || h.tier === 4))
  );
  return [...anchors, ...retained].sort((a, b) => a.tier - b.tier || a.type.localeCompare(b.type));
}
