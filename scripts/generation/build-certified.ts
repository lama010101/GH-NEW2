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
  certifiedCountryFromReverseGeocode,
  certifiedMixClassForP31,
  evaluateCertifiedMixCap,
  evaluateSingleYearRule,
  findDuplicateEvent,
  findEvidencePassage,
  htmlToText,
  sourceUrlAllowed,
  validateCertifiedHints,
  type CertifiedMixClass,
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
  exclusions?: Array<{ qid: string; reason: string }>;
  proposals: Record<string, string[]>;
};
type AnchorConfig = { anchors: Array<{ qid: string; sourceUrls: string[] }> };

type ReverseGeo = {
  countryCode: string | null;
  displayName: string | null;
  regionCode: string | null;
  city: string | null;
  country: string | null;
  placeNames: string[];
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
  mixClass: CertifiedMixClass;
};

const lastHit: Record<string, number> = {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function throttle(service: string, gapMs: number): Promise<void> {
  const now = Date.now();
  const at = Math.max(now, (lastHit[service] ?? 0) + gapMs);
  lastHit[service] = at;
  const wait = at - now;
  if (wait > 0) await sleep(wait);
}

type PageResponse = { status: number; text: string | null };
export type PageCache = Map<string, Promise<PageResponse>>;

async function mapWithConcurrency<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return out;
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

export async function fetchText(url: string, timeoutMs = 30000): Promise<PageResponse> {
  const host = new URL(url).hostname;
  for (let attempt = 0; attempt <= 2; attempt += 1) {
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
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        await sleep(1500);
        continue;
      }
      if (!res.ok) return { status: res.status, text: null };
      return { status: res.status, text: await res.text() };
    } catch {
      clearTimeout(timer);
      if (attempt === 2) return { status: 0, text: null };
      await sleep(1500);
    }
  }
  return { status: 0, text: null };
}

function fetchTextCached(url: string, cache: PageCache | undefined): Promise<PageResponse> {
  if (!cache) return fetchText(url);
  let pending = cache.get(url);
  if (!pending) {
    pending = fetchText(url);
    cache.set(url, pending);
  }
  return pending;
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
  const r = await fetchJson(url, `wiki:${lang}`, 250, 30000, 3);
  const extract = r.body && typeof r.body === "object" ? (r.body as { extract?: unknown }).extract : null;
  if (typeof extract === "string" && extract.trim()) return { status: r.status, extract };
  const fallbackUrl = `https://${lang}.wikipedia.org/w/api.php?` + new URLSearchParams({
    action: "query",
    prop: "extracts",
    exintro: "1",
    explaintext: "1",
    redirects: "1",
    titles: title,
    format: "json",
    formatversion: "2",
  });
  const fallback = await fetchJson(fallbackUrl, `wiki:${lang}`, 250, 30000, 3);
  const page = fallback.body && typeof fallback.body === "object"
    ? (fallback.body as { query?: { pages?: Array<{ extract?: unknown; missing?: unknown }> } }).query?.pages?.[0]
    : null;
  const fallbackExtract = page && typeof page.extract === "string" && page.extract.trim() ? page.extract : null;
  return { status: fallbackExtract ? fallback.status : r.status, extract: fallbackExtract };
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

function reversePlaceNames(address: Record<string, unknown> | undefined): string[] {
  if (!address) return [];
  const out: string[] = [];
  for (const key of ["city", "town", "village", "municipality", "hamlet", "locality", "city_district", "county", "state", "province", "region"]) {
    const value = address[key];
    if (typeof value !== "string" || !value.trim()) continue;
    const place = value.trim();
    if (/^(north|south|east|west)$/i.test(place)) continue;
    if (!out.includes(place)) out.push(place);
  }
  return out;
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
      placeNames: reversePlaceNames(body.address),
    },
  };
}

function entityLabel(entity: WdEntity | undefined): string | null {
  return entity?.labels?.en?.value?.trim() || null;
}

function entityAliases(entity: WdEntity): string[] {
  return (entity.aliases?.en ?? []).map((row) => row.value).filter((v) => typeof v === "string" && v.trim());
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
  pageCache?: PageCache;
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
    reverse = z5.geo
      ? {
          ...z5.geo,
          city: reverse?.city ?? null,
          placeNames: [...new Set([...(reverse?.placeNames ?? []), ...z5.geo.placeNames])],
        }
      : reverse;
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
  for (const place of [...reverse.placeNames, ...(reverse.country ? [reverse.country] : [])]) {
    if (!placeNames.includes(place)) placeNames.push(place);
  }
  const placeName = placeNames[0] ?? null;
  const country = certifiedCountryFromReverseGeocode({ reverseCountry: reverse.country });
  if (!placeName) return { ok: false, qid: input.qid, reason: "r5_missing_place" };
  if (!country) return { ok: false, qid: input.qid, reason: "r5_missing_reverse_country" };
  const continent = continentForCountryCode(reverse.countryCode, initial.coords.lat, initial.coords.lon, reverse.regionCode);
  if (continent === "unknown") return { ok: false, qid: input.qid, reason: "r5_unknown_continent" };

  const candidates = input.sourceUrls.filter((url) => sourceUrlAllowed(url, input.allowedDomains));
  if (!candidates.length) return { ok: false, qid: input.qid, reason: "r3_no_allowlisted_source_url" };
  let sawFetchablePage = false;
  let lastStatus = 0;
  for (const url of candidates) {
    const page = await fetchTextCached(url, input.pageCache);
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

type BatchDbRow = CandidateDbRow & {
  title: string | null;
  latitude: number | null;
  longitude: number | null;
  p31: unknown;
};

type ValidatedEventInput = {
  id: string;
  title: string;
  year: number;
  lat: number | null;
  lon: number | null;
};

type BatchAcceptedEvent = {
  id: string;
  qid: string;
  title: string;
  year: number;
  lat: number;
  lon: number;
  mixClass: CertifiedMixClass;
};

type CandidateRuleOutcome =
  | { ok: true; detail: CertifiedRowDetail; accepted: BatchAcceptedEvent }
  | { ok: false; qid: string; reason: string; matchedEventId?: string; matchedBatchQid?: string };

function p31Array(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((row): row is string => typeof row === "string") : [];
}

function acceptedFromDetail(detail: CertifiedRowDetail): BatchAcceptedEvent {
  return {
    id: detail.id,
    qid: detail.qid,
    title: detail.title,
    year: detail.year,
    lat: detail.coords.lat,
    lon: detail.coords.lon,
    mixClass: detail.mixClass,
  };
}

export async function loadValidatedEvents(pool: Pool): Promise<ValidatedEventInput[]> {
  const rows = await pool.query<{
    id: string;
    title: string | null;
    event_year: number | null;
    latitude: number | null;
    longitude: number | null;
  }>(
    `SELECT e.id,e.title,e.event_year,l.latitude,l.longitude
     FROM public.events e
     LEFT JOIN public.locations l ON l.event_id=e.id
     WHERE e.status='validated'
     ORDER BY e.id`
  );
  return rows.rows
    .filter((row): row is typeof row & { title: string; event_year: number } => Boolean(row.title) && row.event_year != null)
    .map((row) => ({
      id: row.id,
      title: row.title,
      year: row.event_year,
      lat: row.latitude,
      lon: row.longitude,
    }));
}

type CandidatePreparation =
  | { ok: true; detail: CertifiedRowDetail }
  | { ok: false; qid: string; reason: string };

async function prepareCandidateDetail(input: {
  row: CandidateDbRow;
  sourceUrls: readonly string[];
  allowedDomains: readonly string[];
  entityCache: Record<string, WdEntity>;
  pageCache?: PageCache;
  anchors: readonly CertifiedReferenceAnchor[];
  anchorEvidence: Map<string, CertifiedFacts>;
  exclusions: ReadonlyMap<string, string>;
}): Promise<CandidatePreparation> {
  const qid = input.row.wikidata_qid;
  const exclusion = input.exclusions.get(qid);
  if (exclusion) return { ok: false, qid, reason: `excluded_qid_${exclusion}` };

  const cached = input.anchorEvidence.get(qid);
  const facts = cached ?? await certifyQidFacts({
    qid,
    sourceUrls: input.sourceUrls,
    allowedDomains: input.allowedDomains,
    entityCache: input.entityCache,
    pageCache: input.pageCache,
  });
  if (!facts.ok) return { ok: false, qid, reason: facts.reason };
  const detail = buildRowDetail(input.row, facts, input.anchors);
  if (!detail.ok) return { ok: false, qid, reason: detail.reason };
  return { ok: true, detail };
}

function evaluatePreparedCandidate(input: {
  preparation: CandidatePreparation;
  validatedEvents: readonly ValidatedEventInput[];
  acceptedBatch: readonly BatchAcceptedEvent[];
}): CandidateRuleOutcome {
  if (!input.preparation.ok) return input.preparation;
  const detail = input.preparation.detail;
  const qid = detail.qid;
  const candidate = {
    title: detail.title,
    year: detail.year,
    lat: detail.coords.lat,
    lon: detail.coords.lon,
  };
  const validatedDuplicate = findDuplicateEvent(candidate, input.validatedEvents);
  if (validatedDuplicate) {
    return {
      ok: false,
      qid,
      reason: `r9_duplicate_validated_${validatedDuplicate.reason}`,
      matchedEventId: validatedDuplicate.event.id,
    };
  }
  const batchDuplicate = findDuplicateEvent(candidate, input.acceptedBatch);
  if (batchDuplicate) {
    return {
      ok: false,
      qid,
      reason: `r9_duplicate_batch_${batchDuplicate.reason}`,
      matchedBatchQid: batchDuplicate.event.qid,
    };
  }
  const mix = evaluateCertifiedMixCap([...input.acceptedBatch.map((row) => row.mixClass), detail.mixClass]);
  if (!mix.ok) return { ok: false, qid, reason: `r10_${mix.reason}` };
  return { ok: true, detail, accepted: acceptedFromDetail(detail) };
}

export async function certifyAnchors(input: {
  anchorConfig: AnchorConfig;
  allowedDomains: readonly string[];
  entityCache: Record<string, WdEntity>;
  pageCache?: PageCache;
}): Promise<{ anchors: CertifiedReferenceAnchor[]; failures: Array<{ qid: string; reason: string }>; evidence: Map<string, CertifiedFacts> }> {
  const anchors: CertifiedReferenceAnchor[] = [];
  const failures: Array<{ qid: string; reason: string }> = [];
  const evidence = new Map<string, CertifiedFacts>();
  const results = await mapWithConcurrency(input.anchorConfig.anchors, 3, (entry) => certifyQidFacts({
    qid: entry.qid,
    sourceUrls: entry.sourceUrls,
    allowedDomains: input.allowedDomains,
    entityCache: input.entityCache,
    pageCache: input.pageCache,
  }));
  for (const [index, entry] of input.anchorConfig.anchors.entries()) {
    const result = results[index];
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
    mixClass: certifiedMixClassForP31(facts.fact.p31),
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
      mix_class: detail.mixClass,
    },
  };
}

function certifiedRowParams(detail: CertifiedRowDetail): unknown[] {
  return [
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
  ];
}

const CERTIFIED_ROW_UPDATE_SQL = `UPDATE public.generation_candidates SET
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
  updated_at=now()`;

async function writeCertifiedRow(pool: Pool, detail: CertifiedRowDetail): Promise<number> {
  const result = await pool.query(
    `${CERTIFIED_ROW_UPDATE_SQL}
     WHERE id=$1 AND status IN ('new','rejected')`,
    certifiedRowParams(detail)
  );
  return result.rowCount ?? 0;
}

async function writeRecertifiedRow(pool: Pool, detail: CertifiedRowDetail): Promise<number> {
  const result = await pool.query(
    `${CERTIFIED_ROW_UPDATE_SQL}
     WHERE id=$1 AND checks->>'batch'=$18`,
    [...certifiedRowParams(detail), CERTIFIED_BATCH]
  );
  return result.rowCount ?? 0;
}

async function rejectCertifiedRow(pool: Pool, id: string, reason: string): Promise<number> {
  const checksPatch = {
    batch: CERTIFIED_BATCH,
    rules: CERTIFIED_RULES,
    rejection_reason: reason,
    certified: {
      pass: false,
      reason,
    },
  };
  const result = await pool.query(
    `UPDATE public.generation_candidates SET
       status='rejected',
       checks=coalesce(checks,'{}'::jsonb) || $2::jsonb,
       updated_at=now()
     WHERE id=$1 AND checks->>'batch'=$3`,
    [id, JSON.stringify(checksPatch), CERTIFIED_BATCH]
  );
  return result.rowCount ?? 0;
}

function countDrop(dropCounts: Record<string, number>, reason: string): void {
  dropCounts[reason] = (dropCounts[reason] ?? 0) + 1;
}

async function main(): Promise<void> {
  const flags = parseFlags();
  const write = flags.has("write");
  const recertify = flags.has("recertify");
  const limit = Math.min(50, flagNumber(flags, "limit", 50));
  const scanLimit = flagNumber(flags, "scan-limit", 160);
  const outPath = typeof flags.get("out") === "string" ? String(flags.get("out")) : null;
  const sourceConfig = loadJson<SourceConfig>("scripts/generation/certified-sources.json");
  const anchorConfig = loadJson<AnchorConfig>("scripts/generation/reference-anchors.json");
  const allowedDomains = sourceConfig.allowlist.map((row) => row.domain);
  const exclusions = new Map((sourceConfig.exclusions ?? []).map((row) => [row.qid, row.reason]));
  const entityCache: Record<string, WdEntity> = {};
  const pageCache: PageCache = new Map();
  const pool = makePool();
  const dropCounts: Record<string, number> = {};
  const passing: CertifiedRowDetail[] = [];
  const acceptedBatch: BatchAcceptedEvent[] = [];
  const dropped: Array<{ qid: string; id?: string; reason: string; matched_event_id?: string; matched_batch_qid?: string }> = [];
  let recertifiedPassed = 0;
  let recertifiedRejected = 0;
  try {
    const anchorResults = await certifyAnchors({ anchorConfig, allowedDomains, entityCache, pageCache });
    if (anchorResults.anchors.length < 3) throw new Error(`certified_reference_anchors_${anchorResults.anchors.length}_below_3`);
    const validatedEvents = await loadValidatedEvents(pool);
    log(`[build] validated_events=${validatedEvents.length} exclusions=${exclusions.size} mode=${recertify ? "RECERTIFY" : "BUILD"}-${write ? "WRITE" : "DRY-RUN"}`);

    const batchQids = new Set<string>();
    const noteDrop = (row: CandidateDbRow, outcome: Extract<CandidateRuleOutcome, { ok: false }>): void => {
      countDrop(dropCounts, outcome.reason);
      dropped.push({
        qid: outcome.qid,
        id: row.id,
        reason: outcome.reason,
        matched_event_id: outcome.matchedEventId,
        matched_batch_qid: outcome.matchedBatchQid,
      });
      const matched = outcome.matchedEventId ? ` matched_event=${outcome.matchedEventId}` : outcome.matchedBatchQid ? ` matched_batch_qid=${outcome.matchedBatchQid}` : "";
      log(`[build] drop ${outcome.qid} ${outcome.reason}${matched}`);
    };

    if (recertify) {
      const batchRows = await pool.query<CandidateDbRow>(
        `SELECT id,status,wikidata_qid,wd_label,event_year,sitelinks
         FROM public.generation_candidates
         WHERE checks->>'batch'=$1
         ORDER BY event_year NULLS LAST, wikidata_qid`,
        [CERTIFIED_BATCH]
      );
      log(`[build] recertify_rows=${batchRows.rows.length}`);
      for (const row of batchRows.rows) batchQids.add(row.wikidata_qid);
      const preparations = await mapWithConcurrency(batchRows.rows, 4, (row) => prepareCandidateDetail({
        row,
        sourceUrls: sourceConfig.proposals[row.wikidata_qid] ?? [],
        allowedDomains,
        entityCache,
        pageCache,
        anchors: anchorResults.anchors,
        anchorEvidence: anchorResults.evidence,
        exclusions,
      }));
      for (const [index, row] of batchRows.rows.entries()) {
        const outcome = evaluatePreparedCandidate({
          preparation: preparations[index],
          validatedEvents,
          acceptedBatch,
        });
        if (!outcome.ok) {
          recertifiedRejected += 1;
          noteDrop(row, outcome);
          if (write) {
            const count = await rejectCertifiedRow(pool, row.id, outcome.reason);
            if (count !== 1) throw new Error(`recertify_reject_write_failed_${row.wikidata_qid}`);
          }
          continue;
        }
        if (write) {
          const count = await writeRecertifiedRow(pool, outcome.detail);
          if (count !== 1) throw new Error(`recertify_pass_write_failed_${row.wikidata_qid}`);
        }
        recertifiedPassed += 1;
        acceptedBatch.push(outcome.accepted);
        passing.push(outcome.detail);
        log(`[build] ok ${outcome.detail.qid} ${outcome.detail.title}`);
      }
    } else {
      const existingRows = await pool.query<BatchDbRow>(
        `SELECT id,status,wikidata_qid,wd_label,event_year,sitelinks,title,latitude,longitude,p31
         FROM public.generation_candidates
         WHERE checks->>'batch'=$1 AND status='narrated'
         ORDER BY event_year NULLS LAST, wikidata_qid`,
        [CERTIFIED_BATCH]
      );
      for (const row of existingRows.rows) {
        batchQids.add(row.wikidata_qid);
        if (!row.title || row.event_year == null || row.latitude == null || row.longitude == null) continue;
        acceptedBatch.push({
          id: row.id,
          qid: row.wikidata_qid,
          title: row.title,
          year: row.event_year,
          lat: row.latitude,
          lon: row.longitude,
          mixClass: certifiedMixClassForP31(p31Array(row.p31)),
        });
      }
      log(`[build] existing_passing_rows=${acceptedBatch.length}`);
    }

    const requestedIds = flagIds(flags, "candidate-ids");
    const proposalQids = Object.keys(sourceConfig.proposals);
    const qids = requestedIds.length ? requestedIds.filter((id) => /^Q\d+$/.test(id)) : proposalQids;
    const fillQids = qids.filter((qid) => !batchQids.has(qid));
    let candidateCount = 0;
    if (acceptedBatch.length < limit && fillQids.length) {
      const dbRows = await pool.query<CandidateDbRow & { p31: unknown }>(
        `SELECT id,status,wikidata_qid,wd_label,event_year,sitelinks,p31
         FROM public.generation_candidates
         WHERE wikidata_qid=ANY($1::text[])
           AND (status='new' OR (status='rejected' AND checks->>'batch' IS NULL))
         ORDER BY sitelinks DESC NULLS LAST, event_year
         LIMIT $2`,
        [fillQids, scanLimit]
      );
      candidateCount = dbRows.rows.length;
      const mixPriority = { other: 0, diplomatic: 1, conflict: 2 } as const;
      const fillRows = dbRows.rows
        .map((row, index) => ({ row, index, mixClass: certifiedMixClassForP31(p31Array(row.p31)) }))
        .sort((a, b) => mixPriority[a.mixClass] - mixPriority[b.mixClass] || a.index - b.index)
        .map(({ row }) => row);
      log(`[build] fill_candidates=${dbRows.rows.length} target=${limit} accepted=${acceptedBatch.length}`);
      for (let chunkStart = 0; chunkStart < fillRows.length && acceptedBatch.length < limit; chunkStart += 12) {
        const chunk = fillRows.slice(chunkStart, chunkStart + 12);
        const preparations = await mapWithConcurrency(chunk, 4, (row) => prepareCandidateDetail({
          row,
          sourceUrls: sourceConfig.proposals[row.wikidata_qid] ?? [],
          allowedDomains,
          entityCache,
          pageCache,
          anchors: anchorResults.anchors,
          anchorEvidence: anchorResults.evidence,
          exclusions,
        }));
        for (const [index, row] of chunk.entries()) {
          if (acceptedBatch.length >= limit) break;
          const outcome = evaluatePreparedCandidate({
            preparation: preparations[index],
            validatedEvents,
            acceptedBatch,
          });
          if (!outcome.ok) {
            noteDrop(row, outcome);
            continue;
          }
          if (write) {
            const count = await writeCertifiedRow(pool, outcome.detail);
            if (count !== 1) {
              countDrop(dropCounts, "r8_db_row_not_written");
              dropped.push({ qid: outcome.detail.qid, id: row.id, reason: "r8_db_row_not_written" });
              log(`[build] drop ${outcome.detail.qid} r8_db_row_not_written`);
              continue;
            }
          }
          acceptedBatch.push(outcome.accepted);
          passing.push(outcome.detail);
          log(`[build] ok ${outcome.detail.qid} ${outcome.detail.title}`);
        }
      }
    }

    const mixCounts = { conflict: 0, diplomatic: 0, other: 0 };
    for (const row of acceptedBatch) mixCounts[row.mixClass] += 1;
    const duplicatesFound = dropped.filter((row) => row.reason.startsWith("r9_duplicate_")).length;
    const report = {
      batch: CERTIFIED_BATCH,
      rules: CERTIFIED_RULES,
      mode: `${recertify ? "recertify-" : ""}${write ? "write" : "dry-run"}`,
      counts: {
        written: write ? passing.length : 0,
        certified: passing.length,
        accepted_batch: acceptedBatch.length,
        fill_candidates: candidateCount,
        recertified_passed: recertifiedPassed,
        recertified_rejected: recertifiedRejected,
        duplicates_found: duplicatesFound,
        mix_conflict: mixCounts.conflict,
        mix_diplomatic: mixCounts.diplomatic,
        mix_other: mixCounts.other,
        dropped_total: dropped.length,
        dropped_by_reason: dropCounts,
        anchors_ok: anchorResults.anchors.length,
        anchors_dropped: anchorResults.failures.length,
      },
      anchor_failures: anchorResults.failures,
      dropped,
      rows: passing.map((detail) => ({
        id: detail.id,
        qid: detail.qid,
        title: detail.title,
        year: detail.year,
        place: detail.placeName,
        country: detail.country,
        type: detail.mixClass,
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
    log(`[build] done certified=${passing.length} accepted=${acceptedBatch.length} written=${write ? passing.length : 0} dropped=${dropped.length}`);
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
