// GEN-BUILD-EVENTS50-0101-002 — fixed-rule certified event builder.
// Dry-run by default; --write updates only input generation_candidates rows that pass R1-R8.

import { readFileSync, writeFileSync } from "fs";
import { pathToFileURL } from "url";
import { Pool } from "pg";
import { certifyFacts, containsYear, SUPPORT_LANGS } from "../../src/core/factLock";
import { continentForCountryCode } from "../../src/core/continents";
import {
  buildCertifiedDescription,
  buildCertifiedHints,
  buildCertifiedImagePrompts,
  evaluateSingleYearRule,
  findEvidencePassage,
  htmlToText,
  sourceUrlAllowed,
  validateCertifiedHints,
  type CertifiedReferenceAnchor,
} from "../../src/core/certifiedEvent";
import type { CandidateHint } from "../../src/core/narrationGrounding";
import type { WdEntity } from "../../src/core/wikidataMatch";
import { flagIds, flagNumber, log, logError, parseFlags } from "./pipelineCommon";

export const CERTIFIED_BATCH = "events50-0101-v2";
export const CERTIFIED_RULES = "certified-v1";

const EVENT_CLASSES = new Set([
  "Q178561", // battle
  "Q131569", // treaty
  "Q8065", // natural disaster
  "Q7944", // earthquake
  "Q124757", // riot
  "Q3839081", // disaster
  "Q40231", // public election
  "Q198", // war
]);
const FICTIONAL_CLASSES = new Set([
  "Q15632617",
  "Q65924737",
  "Q14514600",
  "Q100708514",
  "Q4271324",
  "Q2239243",
  "Q105091982",
  "Q3895768",
]);
const UA = "GuessHistoryBot/1.0 (https://www.guess-history.com; certified events fixed-rule pipeline)";

type SourceConfig = {
  allowlist: Array<{ domain: string }>;
  proposals: Record<string, string[]>;
};
type AnchorConfig = { anchors: Array<{ qid: string; sourceUrls: string[] }> };

type ReverseGeo = {
  countryCode: string | null;
  displayName: string | null;
  regionCode: string | null;
  city: string | null;
  country: string | null;
};

export type CertifiedFacts = {
  ok: true;
  qid: string;
  title: string;
  aliases: string[];
  year: number;
  eventDate: string;
  precision: number;
  coords: { lat: number; lon: number };
  placeName: string;
  placeNames: string[];
  country: string;
  continent: string;
  sourceUrl: string;
  wikidataUrl: string;
  passage: string;
  sourceStatus: number;
  wikidataPassage: string;
  fact: ReturnType<typeof certifyFacts>;
  reverseGeocode: ReverseGeo;
  extracts: Record<string, string | null>;
};

export type CertificationFailure = { ok: false; qid: string; reason: string };
export type CertificationResult = CertifiedFacts | CertificationFailure;

export type CertifiedRowDetail = CertifiedFacts & {
  id: string;
  description: string;
  hints: CandidateHint[];
  aiPrompt: string;
  negativePrompt: string;
  referenceAnchorCount: number;
};

const lastHit: Record<string, number> = {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function throttle(service: string, gapMs: number): Promise<void> {
  const wait = gapMs - (Date.now() - (lastHit[service] ?? 0));
  if (wait > 0) await sleep(wait);
  lastHit[service] = Date.now();
}

async function fetchJson(url: string, service: string, gapMs: number, timeoutMs = 30000, retries = 2): Promise<{ status: number; body: unknown }> {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    await throttle(service, gapMs);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: ctrl.signal });
      clearTimeout(timer);
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        await sleep(Math.min(8000, 1000 * 2 ** attempt));
        continue;
      }
      const body = res.ok ? await res.json().catch(() => null) : null;
      return { status: res.status, body };
    } catch {
      clearTimeout(timer);
      if (attempt === retries) return { status: 0, body: null };
      await sleep(Math.min(8000, 1000 * 2 ** attempt));
    }
  }
  return { status: 0, body: null };
}

export async function fetchText(url: string, timeoutMs = 30000): Promise<{ status: number; text: string | null }> {
  const host = new URL(url).hostname;
  for (let attempt = 0; attempt <= 1; attempt += 1) {
    await throttle(`page:${host}`, 500);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml" },
        signal: ctrl.signal,
        redirect: "follow",
      });
      clearTimeout(timer);
      if ((res.status === 429 || res.status >= 500) && attempt < 1) {
        await sleep(1500);
        continue;
      }
      if (!res.ok) return { status: res.status, text: null };
      return { status: res.status, text: await res.text() };
    } catch {
      clearTimeout(timer);
      if (attempt === 1) return { status: 0, text: null };
      await sleep(1500);
    }
  }
  return { status: 0, text: null };
}

type Snak = {
  rank?: unknown;
  mainsnak?: { datavalue?: { value?: unknown } };
};
function snaksOf(entity: WdEntity | undefined, prop: string): Snak[] {
  return ((entity?.claims?.[prop] ?? []) as unknown as Snak[]) ?? [];
}
function claimItemIds(entity: WdEntity | undefined, prop: string): string[] {
  const out: string[] = [];
  for (const snak of snaksOf(entity, prop)) {
    if (snak.rank === "deprecated") continue;
    const value = snak.mainsnak?.datavalue?.value;
    const id = value != null && typeof value === "object" ? (value as { id?: unknown }).id : undefined;
    if (typeof id === "string" && id) out.push(id);
  }
  return out;
}

async function ensureEntities(ids: string[], props: string, cache: Record<string, WdEntity>): Promise<number> {
  const missing = [...new Set(ids)].filter((id) => !(id in cache));
  let worstStatus = 200;
  for (let i = 0; i < missing.length; i += 50) {
    const batch = missing.slice(i, i + 50);
    if (!batch.length) continue;
    const url = "https://www.wikidata.org/w/api.php?" + new URLSearchParams({
      action: "wbgetentities",
      ids: batch.join("|"),
      props,
      languages: "en",
      format: "json",
    });
    const r = await fetchJson(url, "wikidata", 250, 45000, 3);
    if (r.status !== 200 || !r.body || typeof r.body !== "object") {
      worstStatus = r.status;
      continue;
    }
    const entities = (r.body as { entities?: Record<string, WdEntity> }).entities ?? {};
    for (const [qid, entity] of Object.entries(entities)) {
      if (entity && typeof entity === "object") cache[qid] = entity;
    }
  }
  return missing.every((id) => id in cache) ? 200 : worstStatus;
}

async function fetchClosure(candidateQid: string, cache: Record<string, WdEntity>): Promise<number> {
  const status = await ensureEntities([candidateQid], "claims|labels|aliases|sitelinks", cache);
  if (status !== 200 || !cache[candidateQid]) return status;
  for (let round = 0; round < 6; round += 1) {
    const needed = new Set<string>();
    for (const [qid, entity] of Object.entries(cache)) {
      const props = qid === candidateQid ? ["P17", "P276", "P131"] : ["P17", "P131"];
      for (const prop of props) for (const id of claimItemIds(entity, prop)) needed.add(id);
    }
    const fresh = [...needed].filter((id) => !(id in cache));
    if (!fresh.length) break;
    await ensureEntities(fresh, "claims|labels|aliases", cache);
  }
  return 200;
}

function sitelinkTitle(entity: WdEntity, lang: string): string | null {
  const site = entity.sitelinks?.[`${lang}wiki`] as { title?: unknown } | undefined;
  return typeof site?.title === "string" && site.title ? site.title : null;
}

async function wikiExtract(lang: string, title: string): Promise<{ status: number; extract: string | null }> {
  const url = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
  const r = await fetchJson(url, `wiki:${lang}`, 250, 30000, 2);
  const extract = r.body && typeof r.body === "object" ? (r.body as { extract?: unknown }).extract : null;
  return { status: r.status, extract: typeof extract === "string" && extract.trim() ? extract : null };
}

async function fetchSupportingExtracts(entity: WdEntity, year: number): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  const enTitle = sitelinkTitle(entity, "en");
  if (!enTitle) return { en: null };
  const en = await wikiExtract("en", enTitle);
  out.en = en.extract;
  if (!en.extract || !containsYear(en.extract, year, "en")) return out;
  let agreements = 0;
  for (const lang of SUPPORT_LANGS) {
    const title = sitelinkTitle(entity, lang);
    if (!title) {
      out[lang] = null;
      continue;
    }
    const result = await wikiExtract(lang, title);
    out[lang] = result.extract;
    if (result.extract && containsYear(result.extract, year, lang)) agreements += 1;
    if (agreements >= 2) break;
  }
  return out;
}

function reverseCity(address: Record<string, unknown> | undefined): string | null {
  if (!address) return null;
  for (const key of ["city", "town", "village", "municipality", "hamlet", "locality"]) {
    const value = address[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

async function reverseGeocode(coords: { lat: number; lon: number }, zoom: number): Promise<{ status: number; geo: ReverseGeo | null }> {
  const url = "https://nominatim.openstreetmap.org/reverse?" + new URLSearchParams({
    format: "jsonv2",
    lat: String(coords.lat),
    lon: String(coords.lon),
    zoom: String(zoom),
    addressdetails: "1",
    "accept-language": "en",
  });
  const r = await fetchJson(url, "nominatim", 1000, 30000, 2);
  if (r.status !== 200 || !r.body || typeof r.body !== "object") return { status: r.status, geo: null };
  const body = r.body as {
    address?: Record<string, unknown>;
    display_name?: unknown;
  };
  const cc = body.address?.country_code;
  const region = body.address?.["ISO3166-2-lvl4"];
  const country = body.address?.country;
  return {
    status: r.status,
    geo: {
      countryCode: typeof cc === "string" && cc ? cc.toUpperCase() : null,
      displayName: typeof body.display_name === "string" ? body.display_name : null,
      regionCode: typeof region === "string" && region ? region.toUpperCase() : null,
      city: reverseCity(body.address),
      country: typeof country === "string" && country ? country : null,
    },
  };
}

function entityLabel(entity: WdEntity | undefined): string | null {
  return entity?.labels?.en?.value?.trim() || null;
}

function entityAliases(entity: WdEntity): string[] {
  return (entity.aliases?.en ?? []).map((row) => row.value).filter((v) => typeof v === "string" && v.trim());
}

function firstCountryLabel(entity: WdEntity, related: Record<string, WdEntity>): string | null {
  for (const id of claimItemIds(entity, "P17")) {
    const label = entityLabel(related[id]);
    if (label) return label;
  }
  return null;
}

function placeLabels(entity: WdEntity, related: Record<string, WdEntity>): string[] {
  const out: string[] = [];
  for (const id of claimItemIds(entity, "P276")) {
    const place = related[id];
    const label = entityLabel(place);
    if (label && !out.includes(label)) out.push(label);
    for (const alias of place?.aliases?.en ?? []) {
      const value = alias.value?.trim();
      if (value && !/\d/.test(value) && !out.includes(value)) out.push(value);
    }
  }
  return out;
}

export async function certifyQidFacts(input: {
  qid: string;
  sourceUrls: readonly string[];
  allowedDomains: readonly string[];
  entityCache?: Record<string, WdEntity>;
}): Promise<CertificationResult> {
  const cache = input.entityCache ?? {};
  const wikidataUrl = `https://www.wikidata.org/wiki/Special:EntityData/${input.qid}.json`;
  const closureStatus = await fetchClosure(input.qid, cache);
  const entity = cache[input.qid];
  if (closureStatus !== 200 || !entity) return { ok: false, qid: input.qid, reason: `r1_wikidata_http_${closureStatus}` };

  const initial = certifyFacts({
    entity,
    related: cache,
    eventClasses: EVENT_CLASSES,
    fictionalClasses: FICTIONAL_CLASSES,
    extracts: {},
    reverseGeocode: null,
  });
  const initialYear = initial.year;
  if (!initial.gates.G1.ok) return { ok: false, qid: input.qid, reason: `r1_G1_${initial.gates.G1.reason}` };
  if (!initial.gates.G2.ok) return { ok: false, qid: input.qid, reason: `r1_G2_${initial.gates.G2.reason}` };
  if (!initial.gates.G4.ok || !initial.coords || initialYear == null) {
    return { ok: false, qid: input.qid, reason: `r1_G4_${initial.gates.G4.reason ?? "no_coords"}` };
  }

  const extracts = await fetchSupportingExtracts(entity, initialYear);
  const withExtracts = certifyFacts({
    entity,
    related: cache,
    eventClasses: EVENT_CLASSES,
    fictionalClasses: FICTIONAL_CLASSES,
    extracts,
    reverseGeocode: null,
  });
  if (!withExtracts.gates.G3.ok) return { ok: false, qid: input.qid, reason: `r1_G3_${withExtracts.gates.G3.reason}` };

  let reverseStatus = 0;
  let reverse: ReverseGeo | null = null;
  const z14 = await reverseGeocode(initial.coords, 14);
  reverseStatus = z14.status;
  reverse = z14.geo;
  if (!reverse?.countryCode) {
    const z5 = await reverseGeocode(initial.coords, 5);
    reverseStatus = z5.status;
    reverse = z5.geo ? { ...z5.geo, city: reverse?.city ?? null } : reverse;
  }
  const fact = certifyFacts({
    entity,
    related: cache,
    eventClasses: EVENT_CLASSES,
    fictionalClasses: FICTIONAL_CLASSES,
    extracts,
    reverseGeocode: reverse,
  });
  if (!fact.gates.G5.ok) return { ok: false, qid: input.qid, reason: `r1_G5_${fact.gates.G5.reason}` };
  if (!fact.pass) return { ok: false, qid: input.qid, reason: "r1_fact_lock_failed" };
  if (!reverse) return { ok: false, qid: input.qid, reason: `r1_reverse_http_${reverseStatus}` };

  const dateRule = evaluateSingleYearRule(entity);
  if (!dateRule.ok || dateRule.year == null || !dateRule.dateTime || dateRule.precision == null) {
    return { ok: false, qid: input.qid, reason: dateRule.reason ?? "r2_failed" };
  }

  const title = entityLabel(entity);
  if (!title) return { ok: false, qid: input.qid, reason: "r5_missing_english_label" };
  const labels = placeLabels(entity, cache);
  const placeNames = [...labels];
  if (reverse.city && !placeNames.includes(reverse.city)) placeNames.push(reverse.city);
  const placeName = placeNames[0] ?? null;
  const country = firstCountryLabel(entity, cache) ?? reverse.country;
  if (!placeName) return { ok: false, qid: input.qid, reason: "r5_missing_place" };
  if (!country) return { ok: false, qid: input.qid, reason: "r5_missing_country" };
  const continent = continentForCountryCode(reverse.countryCode, initial.coords.lat, initial.coords.lon, reverse.regionCode);
  if (continent === "unknown") return { ok: false, qid: input.qid, reason: "r5_unknown_continent" };

  const candidates = input.sourceUrls.filter((url) => sourceUrlAllowed(url, input.allowedDomains));
  if (!candidates.length) return { ok: false, qid: input.qid, reason: "r3_no_allowlisted_source_url" };
  let sawFetchablePage = false;
  let lastStatus = 0;
  for (const url of candidates) {
    const page = await fetchText(url);
    lastStatus = page.status;
    if (page.status !== 200 || !page.text) continue;
    sawFetchablePage = true;
    const text = htmlToText(page.text);
    const passage = findEvidencePassage(text, {
      title,
      aliases: entityAliases(entity),
      year: dateRule.year,
      placeNames,
    });
    if (!passage) continue;
    return {
      ok: true,
      qid: input.qid,
      title,
      aliases: entityAliases(entity),
      year: dateRule.year,
      eventDate: dateRule.dateTime,
      precision: dateRule.precision,
      coords: initial.coords,
      placeName: passage.placeUsed,
      placeNames,
      country,
      continent,
      sourceUrl: url,
      wikidataUrl,
      passage: passage.passage,
      sourceStatus: page.status,
      wikidataPassage: `${fact.date_prop ?? "date"} ${fact.date_time ?? dateRule.dateTime} precision=${fact.date_precision ?? dateRule.precision}`,
      fact,
      reverseGeocode: reverse,
      extracts,
    };
  }
  return {
    ok: false,
    qid: input.qid,
    reason: sawFetchablePage ? "r4_no_single_passage_name_year_place" : `r4_source_http_${lastStatus}`,
  };
}

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

function dbConnectionString(): string {
  const raw = process.env.SUPABASE_DB_CONNECTION ?? process.env.GH_SUPABASE_DB_CONNECTION;
  if (!raw) throw new Error("missing_env_SUPABASE_DB_CONNECTION");
  return raw.startsWith("SUPABASE_DB_CONNECTION=") ? raw.slice("SUPABASE_DB_CONNECTION=".length) : raw;
}

export function makePool(): Pool {
  return new Pool({
    connectionString: dbConnectionString(),
    ssl: { rejectUnauthorized: false },
    max: 2,
    min: 0,
    connectionTimeoutMillis: 20000,
    idleTimeoutMillis: 10000,
    allowExitOnIdle: true,
  });
}

type CandidateDbRow = {
  id: string;
  status: string;
  wikidata_qid: string;
  wd_label: string | null;
  event_year: number | null;
  sitelinks: number | null;
};

export async function certifyAnchors(input: {
  anchorConfig: AnchorConfig;
  allowedDomains: readonly string[];
  entityCache: Record<string, WdEntity>;
}): Promise<{ anchors: CertifiedReferenceAnchor[]; failures: Array<{ qid: string; reason: string }>; evidence: Map<string, CertifiedFacts> }> {
  const anchors: CertifiedReferenceAnchor[] = [];
  const failures: Array<{ qid: string; reason: string }> = [];
  const evidence = new Map<string, CertifiedFacts>();
  for (const entry of input.anchorConfig.anchors) {
    const result = await certifyQidFacts({
      qid: entry.qid,
      sourceUrls: entry.sourceUrls,
      allowedDomains: input.allowedDomains,
      entityCache: input.entityCache,
    });
    if (!result.ok) {
      failures.push({ qid: entry.qid, reason: result.reason });
      log(`[anchors] drop ${entry.qid} ${result.reason}`);
      continue;
    }
    evidence.set(entry.qid, result);
    anchors.push({
      qid: result.qid,
      name: result.title,
      year: result.year,
      lat: result.coords.lat,
      lon: result.coords.lon,
      placeName: result.placeName,
      country: result.country,
    });
    log(`[anchors] ok ${entry.qid} ${result.title}`);
  }
  return { anchors, failures, evidence };
}

export function buildRowDetail(row: CandidateDbRow, facts: CertifiedFacts, anchors: readonly CertifiedReferenceAnchor[]): CertifiedRowDetail | CertificationFailure {
  const hints = buildCertifiedHints({
    year: facts.year,
    lat: facts.coords.lat,
    lon: facts.coords.lon,
    continent: facts.continent,
    anchors,
    placeNames: [facts.placeName],
  });
  if (!hints) return { ok: false, qid: facts.qid, reason: "r7_insufficient_certified_reference_anchors" };
  const hintRule = validateCertifiedHints(hints, { year: facts.year, placeNames: [facts.placeName] });
  if (!hintRule.ok) return { ok: false, qid: facts.qid, reason: hintRule.reason ?? "r7_invalid_hints" };
  const prompts = buildCertifiedImagePrompts({
    title: facts.title,
    year: facts.year,
    placeName: facts.placeName,
    country: facts.country,
    evidencePassage: facts.passage,
  });
  if (!prompts) return { ok: false, qid: facts.qid, reason: "r8_image_prompt_rule_failed" };
  return {
    ...facts,
    id: row.id,
    description: buildCertifiedDescription({ title: facts.title, placeName: facts.placeName, country: facts.country, year: facts.year }),
    hints,
    aiPrompt: prompts.aiPrompt,
    negativePrompt: prompts.negativePrompt,
    referenceAnchorCount: anchors.length,
  };
}

export function sourceCitationsFor(detail: CertifiedRowDetail): Record<string, unknown> {
  return {
    wikidata_url: detail.wikidataUrl,
    wikidata_passage: detail.wikidataPassage,
    second_source_url: detail.sourceUrl,
    second_source_passage: detail.passage,
    second_source_status: detail.sourceStatus,
    reverse_geocode: {
      country_code: detail.reverseGeocode.countryCode,
      display_name: detail.reverseGeocode.displayName,
      region_code: detail.reverseGeocode.regionCode,
      city: detail.reverseGeocode.city,
      country: detail.reverseGeocode.country,
    },
    extracts: Object.fromEntries(Object.entries(detail.extracts).map(([k, v]) => [k, v ? v.slice(0, 600) : null])),
  };
}

export function checksPatchFor(detail: CertifiedRowDetail): Record<string, unknown> {
  return {
    batch: CERTIFIED_BATCH,
    rules: CERTIFIED_RULES,
    certified: {
      pass: true,
      gates: detail.fact.gates,
      year: detail.year,
      date_time: detail.eventDate,
      date_precision: detail.precision,
      coord_source: detail.fact.coord_source,
      langs_agreed: detail.fact.langsAgreed,
      source_domain: new URL(detail.sourceUrl).hostname,
      passage_chars: detail.passage.length,
      reference_anchor_count: detail.referenceAnchorCount,
    },
  };
}

async function writeCertifiedRow(pool: Pool, detail: CertifiedRowDetail): Promise<number> {
  const result = await pool.query(
    `UPDATE public.generation_candidates SET
       status='narrated',
       title=$2,
       description=$3,
       ai_prompt=$4,
       negative_prompt=$5,
       hints=$6::jsonb,
       event_year=$7,
       event_date=$8,
       date_precision=$9,
       latitude=$10,
       longitude=$11,
       coord_source=$12,
       location_name=$13,
       country=$14,
       continent=$15,
       source_citations=coalesce(source_citations,'{}'::jsonb) || $16::jsonb,
       checks=coalesce(checks,'{}'::jsonb) || $17::jsonb,
       updated_at=now()
     WHERE id=$1 AND status='new'`,
    [
      detail.id,
      detail.title,
      detail.description,
      detail.aiPrompt,
      detail.negativePrompt,
      JSON.stringify(detail.hints),
      detail.year,
      detail.eventDate,
      detail.precision,
      detail.coords.lat,
      detail.coords.lon,
      detail.fact.coord_source,
      detail.placeName,
      detail.country,
      detail.continent,
      JSON.stringify(sourceCitationsFor(detail)),
      JSON.stringify(checksPatchFor(detail)),
    ]
  );
  return result.rowCount ?? 0;
}

function countDrop(dropCounts: Record<string, number>, reason: string): void {
  dropCounts[reason] = (dropCounts[reason] ?? 0) + 1;
}

async function main(): Promise<void> {
  const flags = parseFlags();
  const write = flags.has("write");
  const limit = Math.min(50, flagNumber(flags, "limit", 50));
  const scanLimit = flagNumber(flags, "scan-limit", 120);
  const outPath = typeof flags.get("out") === "string" ? String(flags.get("out")) : null;
  const sourceConfig = loadJson<SourceConfig>("scripts/generation/certified-sources.json");
  const anchorConfig = loadJson<AnchorConfig>("scripts/generation/reference-anchors.json");
  const allowedDomains = sourceConfig.allowlist.map((row) => row.domain);
  const entityCache: Record<string, WdEntity> = {};
  const pool = makePool();
  const dropCounts: Record<string, number> = {};
  const written: CertifiedRowDetail[] = [];
  const dropped: Array<{ qid: string; id?: string; reason: string }> = [];
  try {
    const anchorResults = await certifyAnchors({ anchorConfig, allowedDomains, entityCache });
    if (anchorResults.anchors.length < 3) throw new Error(`certified_reference_anchors_${anchorResults.anchors.length}_below_3`);

    const requestedIds = flagIds(flags, "candidate-ids");
    const proposalQids = Object.keys(sourceConfig.proposals);
    const qids = requestedIds.length ? requestedIds.filter((id) => /^Q\d+$/.test(id)) : proposalQids;
    const dbRows = await pool.query<CandidateDbRow>(
      `SELECT id,status,wikidata_qid,wd_label,event_year,sitelinks
       FROM public.generation_candidates
       WHERE status='new' AND wikidata_qid=ANY($1::text[])
       ORDER BY sitelinks DESC NULLS LAST, event_year
       LIMIT $2`,
      [qids, scanLimit]
    );
    log(`[build] candidates=${dbRows.rows.length} target=${limit} mode=${write ? "WRITE" : "DRY-RUN"}`);

    for (const row of dbRows.rows) {
      if (written.length >= limit) break;
      const qid = row.wikidata_qid;
      let facts: CertificationResult;
      const cached = anchorResults.evidence.get(qid);
      if (cached) {
        facts = cached;
      } else {
        facts = await certifyQidFacts({
          qid,
          sourceUrls: sourceConfig.proposals[qid] ?? [],
          allowedDomains,
          entityCache,
        });
      }
      if (!facts.ok) {
        countDrop(dropCounts, facts.reason);
        dropped.push({ qid, id: row.id, reason: facts.reason });
        log(`[build] drop ${qid} ${facts.reason}`);
        continue;
      }
      const detail = buildRowDetail(row, facts, anchorResults.anchors);
      if (!detail.ok) {
        countDrop(dropCounts, detail.reason);
        dropped.push({ qid, id: row.id, reason: detail.reason });
        log(`[build] drop ${qid} ${detail.reason}`);
        continue;
      }
      if (write) {
        const count = await writeCertifiedRow(pool, detail);
        if (count !== 1) {
          countDrop(dropCounts, "r8_db_row_not_written");
          dropped.push({ qid, id: row.id, reason: "r8_db_row_not_written" });
          log(`[build] drop ${qid} r8_db_row_not_written`);
          continue;
        }
      }
      written.push(detail);
      log(`[build] ok ${qid} ${detail.title}`);
    }

    const report = {
      batch: CERTIFIED_BATCH,
      rules: CERTIFIED_RULES,
      mode: write ? "write" : "dry-run",
      counts: {
        written: write ? written.length : 0,
        certified: written.length,
        dropped_total: dropped.length,
        dropped_by_reason: dropCounts,
        anchors_ok: anchorResults.anchors.length,
        anchors_dropped: anchorResults.failures.length,
      },
      anchor_failures: anchorResults.failures,
      dropped,
      rows: written.map((detail) => ({
        id: detail.id,
        qid: detail.qid,
        title: detail.title,
        year: detail.year,
        place: detail.placeName,
        country: detail.country,
        wikidata_url: detail.wikidataUrl,
        second_source_url: detail.sourceUrl,
        passage: detail.passage,
        description: detail.description,
        hints: detail.hints,
        ai_prompt: detail.aiPrompt,
        negative_prompt: detail.negativePrompt,
      })),
    };
    if (outPath) writeFileSync(outPath, JSON.stringify(report, null, 2));
    log(`[build] done certified=${written.length} written=${write ? written.length : 0} dropped=${dropped.length}`);
    console.log(`BUILD_REPORT_JSON ${JSON.stringify(report.counts)}`);
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;
if (isMain) {
  main().catch((error) => {
    logError(`[build] fatal ${error instanceof Error ? error.message.split("\n")[0] : "unknown"}`);
    process.exit(1);
  });
}
