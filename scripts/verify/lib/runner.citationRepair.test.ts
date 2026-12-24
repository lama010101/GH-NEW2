import { describe, expect, it } from "vitest";
import {
  assessmentWithRepairedCitations,
  proofCoverageRegresses,
  provenCitationQuality,
  readerCitationRepairReason,
} from "../../../src/core/verifyCitationQuality";
import type { ProvenQuote, VerifyEvidenceSource } from "../../../src/core/quoteProof";
import type { VerifyClaim } from "../../../src/core/verifyTypes";
import { judgePrompt } from "./runner";

const claim: VerifyClaim = {
  ref: "test:citation-repair",
  title: "United States Declares War on Mexico!",
  year: 1846,
  place: "Washington, D.C., United States",
  lat: null,
  lon: null,
  description: "On May 13, 1846, the United States Congress approved a declaration of war against Mexico.",
};

function source(id: string, family: string, text: string): VerifyEvidenceSource {
  return { id, url: `https://${family}.example/item`, domain: `${family}.example`, family, text };
}

function proven(sourceId: string, family: string, year = false, place = false): ProvenQuote {
  return {
    source_id: sourceId,
    url: `https://${family}.example/item`,
    domain: `${family}.example`,
    family,
    quote: "exact evidence quote",
    proof: { found: true, year, place },
    discarded: false,
    note: null,
    context: "exact evidence quote",
  };
}

describe("reader citation repair gating", () => {
  it("asks for a reader repair when proven citations use only one of the available independent families", () => {
    const sources = [
      source("S1", "wikimedia", "On May 13, 1846, the United States Congress declared war against Mexico in Washington."),
      source("S2", "openalex.org", "The United States-Mexican War of 1846-1848"),
    ];
    expect(readerCitationRepairReason({ claim, sources, proven: [proven("S1", "wikimedia", true, true)] })).toBe("missing_independent_family_citations");
  });

  it("does not repair when proven citations already span two independent families", () => {
    const sources = [
      source("S1", "wikimedia", "On May 13, 1846, the United States Congress declared war against Mexico in Washington."),
      source("S2", "openalex.org", "The United States-Mexican War of 1846-1848"),
    ];
    const rows = [proven("S1", "wikimedia", true, true), proven("S2", "openalex.org")];
    expect(readerCitationRepairReason({ claim, sources, proven: rows })).toBeNull();
    expect(provenCitationQuality(rows)).toBeGreaterThan(provenCitationQuality([rows[0]]));
  });

  it("repairs empty citations only when the retrieval text is potentially relevant", () => {
    const relevant = [source("S1", "wikimedia", "On May 13, 1846, the United States Congress declared war against Mexico.")];
    const irrelevant = [source("S1", "wikimedia", "A catalogue of unrelated irrigation diagrams and railway timetables.")];
    expect(readerCitationRepairReason({ claim, sources: relevant, proven: [] })).toBe("no_exact_proven_citations");
    expect(readerCitationRepairReason({ claim, sources: irrelevant, proven: [] })).toBeNull();
  });

  it("keeps the original reader verdict when a repair only improves citation coverage", () => {
    const original = {
      role: "A" as const,
      verdict: "TRUE",
      title_ok: true,
      year_ok: true,
      place_ok: true,
      corrected: null,
      evidence: [{ source_id: "S1", quote: "single family quote" }],
    };
    const repaired = assessmentWithRepairedCitations(original, [
      { source_id: "S1", quote: "single family quote" },
      { source_id: "S2", quote: "independent family quote" },
    ]);
    expect(repaired.verdict).toBe("TRUE");
    expect(repaired.place_ok).toBe(true);
    expect(repaired.evidence).toHaveLength(2);
  });

  it("does not treat a bare matching year in an otherwise unrelated source as relevant", () => {
    const kharkivClaim: VerifyClaim = {
      ...claim,
      title: "Opening of the First Train Station in Kharkiv",
      year: 1869,
    };
    const yearOnly = [source("S1", "openalex.org", "Regional Problems of Public Schools in the Russian Empire in 1869-1878.")];
    expect(readerCitationRepairReason({ claim: kharkivClaim, sources: yearOnly, proven: [] })).toBeNull();
  });
  it("tells judge B to compare title meaning rather than punctuation or presentation", () => {
    const messages = judgePrompt(claim, [proven("S1", "wikimedia", true, true)]);
    const user = messages.find((row) => row.role === "user");
    const payload = JSON.parse(user?.content ?? "{}") as { instructions?: string };
    expect(payload.instructions).toContain("same historical event");
    expect(payload.instructions).toContain("punctuation");
  });

  it("does not trade away proven year or place coverage merely to gain another family", () => {
    const original = [proven("S1", "wikimedia", true, true)];
    const broaderButThinner = [proven("S1", "wikimedia"), proven("S2", "openalex.org")];
    const broaderAndComplete = [proven("S1", "wikimedia", true, true), proven("S2", "openalex.org")];
    expect(proofCoverageRegresses(original, broaderButThinner)).toBe(true);
    expect(proofCoverageRegresses(original, broaderAndComplete)).toBe(false);
  });

});
