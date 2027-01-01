// GEN-BUILD-EVENTS50-0101-002 — fresh-fetch verifier for certified-v1 rows.
import { readFileSync, writeFileSync } from "fs";
import { pathToFileURL } from "url";
import {
  buildCertifiedDescription,
  buildCertifiedImagePrompts,
  certifiedMixClassForP31,
  evaluateCertifiedMixCap,
  findDuplicateEvent,
  findEvidencePassage,
  htmlToText,
  sourceUrlAllowed,
  validateCertifiedHints,
  type CertifiedMixClass,
} from "../../src/core/certifiedEvent";
import type { CandidateHint } from "../../src/core/narrationGrounding";
import type { WdEntity } from "../../src/core/wikidataMatch";
import {
  CERTIFIED_BATCH,
  CERTIFIED_RULES,
  buildRowDetail,
  certifyAnchors,
  certifyQidFacts,
  fetchText,
  loadValidatedEvents,
  makePool,
} from "./build-certified";
import { logError, parseFlags } from "./pipelineCommon";

type StoredRow = {
  id: string;
  status: string;
  wikidata_qid: string;
  title: string | null;
  description: string | null;
  ai_prompt: string | null;
  negative_prompt: string | null;
  event_year: number | null;
  event_date: string | null;
  date_precision: number | null;
  latitude: number | null;
  longitude: number | null;
  coord_source: string | null;
  location_name: string | null;
  country: string | null;
  continent: string | null;
  hints: unknown;
  source_citations: Record<string, unknown> | null;
  checks: Record<string, unknown> | null;
};

type VerifyResult = { id: string; qid: string; pass: boolean; reason: string | null };

type VerifiedBatchEvent = {
  id: string;
  qid: string;
  title: string;
  year: number;
  lat: number;
  lon: number;
  mixClass: CertifiedMixClass;
};

function nearlyEqual(a: number | null, b: number): boolean {
  return a != null && Math.abs(a - b) < 0.000001;
}

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value != null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonicalJson(v)]));
  }
  return value;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonicalJson(a)) === JSON.stringify(canonicalJson(b));
}

function failure(id: string, qid: string, reason: string): VerifyResult {
  return { id, qid, pass: false, reason };
}

async function verifyStoredRow(
  row: StoredRow,
  input: {
    allowedDomains: readonly string[];
    anchors: Awaited<ReturnType<typeof certifyAnchors>>["anchors"];
    anchorEvidence: Awaited<ReturnType<typeof certifyAnchors>>["evidence"];
    entityCache: Record<string, WdEntity>;
    validatedEvents: Awaited<ReturnType<typeof loadValidatedEvents>>;
    acceptedBatch: VerifiedBatchEvent[];
  }
): Promise<VerifyResult> {
  const citations = row.source_citations ?? {};
  const sourceUrl = typeof citations.second_source_url === "string" ? citations.second_source_url : null;
  const storedPassage = typeof citations.second_source_passage === "string" ? citations.second_source_passage : null;
  if (!sourceUrl || !storedPassage) return failure(row.id, row.wikidata_qid, "missing_source_citation_url_or_passage");
  if (row.status !== "narrated") return failure(row.id, row.wikidata_qid, `status_${row.status}_not_narrated`);
  if (row.checks?.batch !== CERTIFIED_BATCH) return failure(row.id, row.wikidata_qid, "checks_batch_mismatch");
  if (row.checks?.rules !== CERTIFIED_RULES) return failure(row.id, row.wikidata_qid, "checks_rules_mismatch");

  const cached0 = input.anchorEvidence.get(row.wikidata_qid);
  const cached = cached0?.sourceUrl === sourceUrl ? cached0 : undefined;
  const facts = cached ?? await certifyQidFacts({
    qid: row.wikidata_qid,
    sourceUrls: [sourceUrl],
    allowedDomains: input.allowedDomains,
    entityCache: input.entityCache,
  });
  if (!facts.ok) return failure(row.id, row.wikidata_qid, `fresh_${facts.reason}`);
  const detail = buildRowDetail(
    { id: row.id, status: row.status, wikidata_qid: row.wikidata_qid, wd_label: row.title, event_year: row.event_year, sitelinks: null },
    facts,
    input.anchors
  );
  if (!detail.ok) return failure(row.id, row.wikidata_qid, `fresh_${detail.reason}`);

  if (row.title !== facts.title) return failure(row.id, row.wikidata_qid, "r5_title_mismatch");
  if (row.event_year !== facts.year) return failure(row.id, row.wikidata_qid, "r5_year_mismatch");
  if (!nearlyEqual(row.latitude, facts.coords.lat) || !nearlyEqual(row.longitude, facts.coords.lon)) {
    return failure(row.id, row.wikidata_qid, "r5_coordinate_mismatch");
  }
  if (row.location_name !== facts.placeName) return failure(row.id, row.wikidata_qid, "r5_place_mismatch");
  if (row.country !== facts.country) return failure(row.id, row.wikidata_qid, "r5_country_mismatch");
  if (row.event_date !== facts.eventDate) return failure(row.id, row.wikidata_qid, "r2_event_date_mismatch");
  if (row.date_precision !== facts.precision) return failure(row.id, row.wikidata_qid, "r2_precision_mismatch");
  const description = buildCertifiedDescription({ title: facts.title, placeName: facts.placeName, country: facts.country, year: facts.year });
  if (row.description !== description) return failure(row.id, row.wikidata_qid, "r6_description_template_mismatch");
  if (!sameJson(row.hints, detail.hints)) return failure(row.id, row.wikidata_qid, "r7_hint_template_mismatch");
  const hintRule = validateCertifiedHints((row.hints ?? []) as CandidateHint[], { year: facts.year, placeNames: [facts.placeName] });
  if (!hintRule.ok) return failure(row.id, row.wikidata_qid, hintRule.reason ?? "r7_invalid_hints");
  const prompts = buildCertifiedImagePrompts({ title: facts.title, year: facts.year, placeName: facts.placeName, country: facts.country, evidencePassage: facts.passage });
  if (!prompts || row.ai_prompt !== prompts.aiPrompt || row.negative_prompt !== prompts.negativePrompt) {
    return failure(row.id, row.wikidata_qid, "r8_image_prompt_mismatch");
  }
  if (storedPassage !== facts.passage) return failure(row.id, row.wikidata_qid, "r4_stored_passage_not_reproduced");

  const candidate = {
    title: facts.title,
    year: facts.year,
    lat: facts.coords.lat,
    lon: facts.coords.lon,
  };
  const validatedDuplicate = findDuplicateEvent(candidate, input.validatedEvents);
  if (validatedDuplicate) {
    return failure(row.id, row.wikidata_qid, `r9_duplicate_validated_${validatedDuplicate.reason}_event_${validatedDuplicate.event.id}`);
  }
  const batchDuplicate = findDuplicateEvent(candidate, input.acceptedBatch);
  if (batchDuplicate) {
    return failure(row.id, row.wikidata_qid, `r9_duplicate_batch_${batchDuplicate.reason}_qid_${batchDuplicate.event.qid}`);
  }
  const mixClass = certifiedMixClassForP31(facts.fact.p31);
  const mix = evaluateCertifiedMixCap([...input.acceptedBatch.map((accepted) => accepted.mixClass), mixClass]);
  if (!mix.ok) return failure(row.id, row.wikidata_qid, `r10_${mix.reason}`);
  input.acceptedBatch.push({
    id: row.id,
    qid: row.wikidata_qid,
    title: facts.title,
    year: facts.year,
    lat: facts.coords.lat,
    lon: facts.coords.lon,
    mixClass,
  });
  return { id: row.id, qid: row.wikidata_qid, pass: true, reason: null };
}

async function negativeCases(first: StoredRow | undefined, allowedDomains: readonly string[]): Promise<Array<{ name: string; rejected: boolean; reason: string }>> {
  const out: Array<{ name: string; rejected: boolean; reason: string }> = [];
  const citations = first?.source_citations ?? {};
  const sourceUrl = typeof citations.second_source_url === "string" ? citations.second_source_url : null;
  const title = first?.title ?? "Battle of Hastings";
  const year = first?.event_year ?? 1066;
  const place = first?.location_name ?? "Hastings";
  let text = `${title} was documented in ${year} near ${place}.`;
  if (sourceUrl) {
    const page = await fetchText(sourceUrl);
    if (page.status === 200 && page.text) text = htmlToText(page.text);
  }
  let wrongYearValue = year + 1;
  while (new RegExp(`(?<!\\d)${Math.abs(wrongYearValue)}(?!\\d)`, "u").test(text) && wrongYearValue < year + 500) wrongYearValue += 1;
  const wrongYear = findEvidencePassage(text, { title, year: wrongYearValue, placeNames: [place] });
  out.push({ name: "wrong_year", rejected: wrongYear == null, reason: wrongYear == null ? "r4_year_not_confirmed" : "accepted_unexpectedly" });
  const wrongPlace = findEvidencePassage(text, { title, year, placeNames: ["Notthecertifiedplace"] });
  out.push({ name: "wrong_place", rejected: wrongPlace == null, reason: wrongPlace == null ? "r4_place_not_confirmed" : "accepted_unexpectedly" });
  const wikiRejected = !sourceUrlAllowed("https://en.wikipedia.org/wiki/Seeded_negative_case", allowedDomains.concat("wikipedia.org"));
  out.push({ name: "wikipedia_second_source", rejected: wikiRejected, reason: wikiRejected ? "r3_forbidden_wikimedia_domain" : "accepted_unexpectedly" });
  const split = `${title}.${"x".repeat(430)} ${year}.${"x".repeat(430)} ${place}.`;
  const splitFound = findEvidencePassage(split, { title, year, placeNames: [place] });
  out.push({ name: "split_passages", rejected: splitFound == null, reason: splitFound == null ? "r4_facts_not_in_one_400_char_passage" : "accepted_unexpectedly" });
  const hints = Array.isArray(first?.hints) ? (first!.hints as CandidateHint[]) : [];
  const badHints = hints.map((hint, index) => index === 0 ? { ...hint, content: `The answer year is ${year}` } : hint);
  const hintRule = validateCertifiedHints(badHints, { year, placeNames: [place] });
  out.push({ name: "answer_year_in_hint", rejected: !hintRule.ok, reason: hintRule.ok ? "accepted_unexpectedly" : hintRule.reason ?? "r7_rejected" });
  return out;
}

async function main(): Promise<void> {
  const flags = parseFlags();
  const outPath = typeof flags.get("out") === "string" ? String(flags.get("out")) : null;
  const sourceConfig = JSON.parse(readFileSync("scripts/generation/certified-sources.json", "utf8")) as { allowlist: Array<{ domain: string }> };
  const anchorConfig = JSON.parse(readFileSync("scripts/generation/reference-anchors.json", "utf8")) as Parameters<typeof certifyAnchors>[0]["anchorConfig"];
  const allowedDomains = sourceConfig.allowlist.map((row) => row.domain);
  const pool = makePool();
  const entityCache: Record<string, WdEntity> = {};
  try {
    const anchorResults = await certifyAnchors({ anchorConfig, allowedDomains, entityCache });
    const rows = await pool.query<StoredRow>(
      `SELECT id,status,wikidata_qid,title,description,ai_prompt,negative_prompt,event_year,event_date,date_precision,
              latitude,longitude,coord_source,location_name,country,continent,hints,source_citations,checks
       FROM public.generation_candidates
       WHERE checks->>'batch'=$1 AND checks->>'rules'=$2
       ORDER BY event_year NULLS LAST, wikidata_qid`,
      [CERTIFIED_BATCH, CERTIFIED_RULES]
    );
    const activeRows = rows.rows.filter((row) => row.status === "narrated");
    const rejectedRows = rows.rows.length - activeRows.length;
    const validatedEvents = await loadValidatedEvents(pool);
    const acceptedBatch: VerifiedBatchEvent[] = [];
    const results: VerifyResult[] = [];
    for (const row of activeRows) {
      const result = await verifyStoredRow(row, {
        allowedDomains,
        anchors: anchorResults.anchors,
        anchorEvidence: anchorResults.evidence,
        entityCache,
        validatedEvents,
        acceptedBatch,
      });
      results.push(result);
      console.log(`GOOD ${result.qid} ${result.pass ? "PASS" : "FAIL"}${result.reason ? ` ${result.reason}` : ""}`);
    }
    const negatives = await negativeCases(activeRows[0], allowedDomains);
    for (const negative of negatives) {
      console.log(`NEGATIVE ${negative.name} ${negative.rejected ? "REJECTED" : "ACCEPTED"} ${negative.reason}`);
    }
    const goodPassed = results.filter((row) => row.pass).length;
    const goodFailed = results.length - goodPassed;
    const negativeRejected = negatives.filter((row) => row.rejected).length;
    const negativeAccepted = negatives.length - negativeRejected;
    const summary = `SUMMARY good_rows=${results.length} good_passed=${goodPassed} good_failed=${goodFailed} rejected_rows=${rejectedRows} negative_cases=${negatives.length} negative_rejected=${negativeRejected} negative_accepted=${negativeAccepted}`;
    console.log(summary);
    if (outPath) writeFileSync(outPath, JSON.stringify({ results, negatives, rejected_rows: rejectedRows, summary }, null, 2));
    if (goodFailed > 0 || negativeAccepted > 0 || results.length === 0) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;
if (isMain) {
  main().catch((error) => {
    logError(`[verify] fatal ${error instanceof Error ? error.message.split("\n")[0] : "unknown"}`);
    process.exit(1);
  });
}
