import { containsYear } from "./factLock";
import { normalizeProofText, type ProvenQuote, type VerifyCitation, type VerifyEvidenceSource } from "./quoteProof";
import type { VerifyClaim } from "./verifyTypes";

const TITLE_STOPWORDS = new Set([
  "opening",
  "first",
  "unveiled",
  "forces",
  "dramatic",
  "tension",
  "pivotal",
  "efforts",
  "witnessed",
  "city",
]);

export function assessmentWithRepairedCitations<T extends object>(
  assessment: T,
  citations: readonly VerifyCitation[],
): T & { evidence: VerifyCitation[] } {
  return { ...assessment, evidence: citations.map((row) => ({ ...row })) };
}

export function survivingProvenQuotes(proven: readonly ProvenQuote[]): ProvenQuote[] {
  return proven.filter((row) => !row.discarded && row.proof.found);
}

export function proofCoverageRegresses(before: readonly ProvenQuote[], after: readonly ProvenQuote[]): boolean {
  const beforeRows = survivingProvenQuotes(before);
  const afterRows = survivingProvenQuotes(after);
  const beforeYear = beforeRows.some((row) => row.proof.year);
  const beforePlace = beforeRows.some((row) => row.proof.place);
  const afterYear = afterRows.some((row) => row.proof.year);
  const afterPlace = afterRows.some((row) => row.proof.place);
  return (beforeYear && !afterYear) || (beforePlace && !afterPlace);
}

export function provenCitationQuality(proven: readonly ProvenQuote[]): number {
  const rows = survivingProvenQuotes(proven);
  if (rows.length === 0) return 0;
  const families = new Set(rows.map((row) => row.family).filter(Boolean));
  return (
    families.size * 100 +
    rows.length * 10 +
    (rows.some((row) => row.proof.year) ? 20 : 0) +
    (rows.some((row) => row.proof.place) ? 20 : 0)
  );
}

function significantTitleTokens(title: string): string[] {
  return [...new Set(
    normalizeProofText(title)
      .split(" ")
      .filter((token) => token.length >= 5 && !TITLE_STOPWORDS.has(token) && !/^\d+$/u.test(token)),
  )];
}

export function sourcePotentiallyRelevant(
  claim: Pick<VerifyClaim, "title" | "year">,
  source: Pick<VerifyEvidenceSource, "text" | "lang">,
): boolean {
  const normalized = normalizeProofText(source.text);
  const tokens = significantTitleTokens(claim.title);
  const hits = tokens.filter((token) => normalized.includes(token)).length;
  if (hits >= Math.min(2, tokens.length)) return true;
  if (tokens.length === 0) return containsYear(source.text, claim.year, source.lang ?? "en");
  return hits >= 1 && containsYear(source.text, claim.year, source.lang ?? "en");
}

export function readerCitationRepairReason(input: {
  claim: Pick<VerifyClaim, "title" | "year">;
  sources: readonly VerifyEvidenceSource[];
  proven: readonly ProvenQuote[];
}): "no_exact_proven_citations" | "missing_independent_family_citations" | null {
  const rows = survivingProvenQuotes(input.proven);
  const relevantSources = input.sources.filter((source) => sourcePotentiallyRelevant(input.claim, source));
  if (rows.length === 0) {
    return relevantSources.length > 0 ? "no_exact_proven_citations" : null;
  }
  const relevantFamilies = new Set(relevantSources.map((source) => source.family).filter(Boolean));
  const provenFamilies = new Set(rows.map((row) => row.family).filter(Boolean));
  if (relevantFamilies.size >= 2 && provenFamilies.size < 2) return "missing_independent_family_citations";
  return null;
}
