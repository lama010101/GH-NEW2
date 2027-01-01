// GEN-BUILD-EVENTS50-0101-002 — pure fixed-rule certification helpers.
// No I/O and no model judgement: callers supply fetched evidence and this
// module only applies deterministic admissibility, passage, template and hint rules.

import { containsYear } from "./factLock";
import {
  centuryLabel,
  decadeLabel,
  normalizeEvidenceText,
  type CandidateHint,
} from "./narrationGrounding";
import { parseWikidataTime, type WdEntity } from "./wikidataMatch";

export type EvidenceFactInput = {
  title: string;
  aliases?: readonly string[];
  year: number;
  placeNames: readonly string[];
};

export type EvidencePassageMatch = {
  passage: string;
  nameUsed: string;
  placeUsed: string;
  chars: number;
};

export type RuleResult = { ok: boolean; reason: string | null };

const MAX_PASSAGE_CHARS = 400;
const CERTIFIED_ANCHOR_SOURCE = "code_anchor";

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compactWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function decodeEntities(value: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
  };
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, body: string) => {
    const lower = body.toLowerCase();
    if (lower in named) return named[lower];
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return whole;
  });
}

/** Visible-ish HTML text for deterministic evidence scanning. Scripts and styles are evidence of nothing. */
export function htmlToText(html: string): string {
  const withoutScripts = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  return compactWhitespace(decodeEntities(withoutScripts.replace(/<[^>]+>/g, " ")));
}

function normalizedPhrase(value: string): string {
  return normalizeEvidenceText(value).replace(/\s+/g, " ").trim();
}

/** Case/accent/punctuation-insensitive whole-phrase containment in normalized evidence text. */
export function containsPhrase(text: string, phrase: string): boolean {
  const haystack = normalizedPhrase(text);
  const needle = normalizedPhrase(phrase);
  if (!haystack || !needle) return false;
  return ` ${haystack} `.includes(` ${needle} `);
}

function factMatch(passage: string, input: EvidenceFactInput): { ok: boolean; nameUsed: string | null; placeUsed: string | null } {
  const names = [input.title, ...(input.aliases ?? [])].map((v) => v.trim()).filter(Boolean);
  const nameUsed = names.find((name) => containsPhrase(passage, name)) ?? null;
  const placeUsed = input.placeNames.map((v) => v.trim()).filter(Boolean).find((place) => containsPhrase(passage, place)) ?? null;
  return {
    ok: nameUsed != null && placeUsed != null && containsYear(passage, input.year, "en"),
    nameUsed,
    placeUsed,
  };
}

function directPhrasePositions(text: string, phrase: string): number[] {
  const needle = phrase.trim();
  if (!needle) return [];
  const re = new RegExp(escapeRe(needle), "giu");
  const out: number[] = [];
  for (const match of text.matchAll(re)) {
    if (typeof match.index === "number") out.push(match.index);
    if (out.length >= 30) break;
  }
  return out;
}

function yearPositions(text: string, year: number): number[] {
  const re = new RegExp(`(?<!\\d)${escapeRe(String(Math.abs(year)))}(?!\\d)`, "gu");
  const out: number[] = [];
  for (const match of text.matchAll(re)) {
    if (typeof match.index === "number") out.push(match.index);
    if (out.length >= 80) break;
  }
  return out;
}

function trimToWordishEdges(passage: string): string {
  return passage.replace(/^[\s,;:()\[\]—–-]+/, "").replace(/[\s,;:()\[\]—–-]+$/, "").trim();
}

/**
 * Finds one passage of at most 400 characters containing the event name (or alias),
 * signed-year-correct year text and a place name. The scan is deterministic and
 * deliberately requires co-occurrence in the same window; distant passages never combine.
 */
export function findEvidencePassage(
  textInput: string,
  input: EvidenceFactInput,
  maxChars = MAX_PASSAGE_CHARS
): EvidencePassageMatch | null {
  const text = compactWhitespace(textInput);
  if (!text || maxChars <= 0 || text.length < 1) return null;
  const width = Math.min(maxChars, MAX_PASSAGE_CHARS);
  const anchors = [input.title, ...(input.aliases ?? [])]
    .flatMap((name) => directPhrasePositions(text, name))
    .sort((a, b) => a - b);
  const positions = anchors.length ? anchors : yearPositions(text, input.year);
  const maxStart = Math.max(0, text.length - width);
  for (const pos of positions) {
    const firstStart = Math.max(0, Math.min(pos - width + 1, maxStart));
    const lastStart = Math.min(pos, maxStart);
    for (let start = firstStart; start <= lastStart; start += 1) {
      const raw = trimToWordishEdges(text.slice(start, Math.min(text.length, start + width)));
      if (raw.length > MAX_PASSAGE_CHARS) continue;
      const match = factMatch(raw, input);
      if (match.ok && match.nameUsed && match.placeUsed) {
        return { passage: raw, nameUsed: match.nameUsed, placeUsed: match.placeUsed, chars: raw.length };
      }
    }
  }
  return null;
}

const FORBIDDEN_SOURCE_HOST_RE = /(^|\.)(wikipedia|wikimedia|wikidata|wikia|fandom|reddit|facebook|x|twitter|instagram|youtube|tiktok)\./i;

/** R3 host admissibility: HTTPS plus exact/subdomain membership in the committed allowlist. */
export function sourceUrlAllowed(url: string, allowedDomains: readonly string[]): boolean {
  let host = "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return false;
    host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return false;
  }
  if (FORBIDDEN_SOURCE_HOST_RE.test(host)) return false;
  return allowedDomains.some((raw) => {
    const domain = raw.toLowerCase().replace(/^www\./, "");
    return host === domain || host.endsWith(`.${domain}`);
  });
}

type Snak = {
  rank?: unknown;
  mainsnak?: { datavalue?: { value?: unknown; type?: string } };
};

function claimValues(entity: WdEntity, prop: string): unknown[] {
  const out: unknown[] = [];
  for (const claim of (entity.claims?.[prop] ?? []) as unknown as Snak[]) {
    if (claim.rank === "deprecated") continue;
    out.push(claim.mainsnak?.datavalue?.value);
  }
  return out;
}

function parseTimeParts(time: string): { year: number; month: number; day: number } | null {
  const m = /^([+-]?)(\d+)-(\d\d)-(\d\d)T/.exec(time);
  if (!m) return null;
  return {
    year: Number(m[2]) * (m[1] === "-" ? -1 : 1),
    month: Number(m[3]),
    day: Number(m[4]),
  };
}

export type SingleYearRuleResult = RuleResult & {
  year: number | null;
  dateTime: string | null;
  precision: number | null;
};

/**
 * R2: exactly one date year, year precision or finer, every end date in the same year,
 * and no pre-1923 Julian/Gregorian boundary date. Month-precision January/December is
 * ambiguous because the exact day is unknown, so it is dropped rather than guessed.
 */
export function evaluateSingleYearRule(entity: WdEntity): SingleYearRuleResult {
  const starts: Array<{ year: number; precision: number; time: string }> = [];
  for (const prop of ["P585", "P580"] as const) {
    for (const value of claimValues(entity, prop)) {
      const parsed = parseWikidataTime(
        value != null && typeof value === "object" ? (value as { time?: unknown; precision?: unknown }) : null
      );
      if (parsed && typeof (value as { time?: unknown }).time === "string") {
        starts.push({ ...parsed, time: (value as { time: string }).time });
      }
    }
  }
  if (starts.length !== 1) {
    return { ok: false, reason: `r2_usable_date_claims_${starts.length}_ne_1`, year: null, dateTime: null, precision: null };
  }
  const start = starts[0];
  if (start.precision < 9) {
    return { ok: false, reason: `r2_precision_${start.precision}_below_year`, year: start.year, dateTime: start.time, precision: start.precision };
  }
  for (const value of claimValues(entity, "P582")) {
    const end = parseWikidataTime(value != null && typeof value === "object" ? (value as { time?: unknown; precision?: unknown }) : null);
    if (end && end.year !== start.year) {
      return { ok: false, reason: `r2_end_year_${end.year}_ne_${start.year}`, year: start.year, dateTime: start.time, precision: start.precision };
    }
  }
  const parts = parseTimeParts(start.time);
  if (parts && start.year < 1923) {
    if (start.precision === 10 && (parts.month === 1 || parts.month === 12)) {
      return { ok: false, reason: "r2_calendar_ambiguous_month", year: start.year, dateTime: start.time, precision: start.precision };
    }
    if (
      start.precision >= 11 &&
      ((parts.month === 12 && parts.day >= 20) || (parts.month === 1 && parts.day <= 15))
    ) {
      return { ok: false, reason: "r2_calendar_ambiguous_date", year: start.year, dateTime: start.time, precision: start.precision };
    }
  }
  return { ok: true, reason: null, year: start.year, dateTime: start.time, precision: start.precision };
}

export type CertifiedReferenceAnchor = {
  qid: string;
  name: string;
  year: number;
  lat: number;
  lon: number;
  placeName: string;
  country: string;
};

export function haversineKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const lat1 = a.lat * rad;
  const lat2 = b.lat * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 6371.0088 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The certified country is authoritative only when it comes from reverse geocoding the event coordinates. */
export function certifiedCountryFromReverseGeocode(input: {
  reverseCountry: string | null | undefined;
  wikidataCountries?: readonly string[];
}): string | null {
  const country = input.reverseCountry?.trim();
  return country ? country : null;
}

export function normalizeEventTitle(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const GENERIC_TITLE_WORDS = new Set([
  "battle",
  "battles",
  "war",
  "wars",
  "siege",
  "sieges",
  "treaty",
  "treaties",
  "convention",
  "conventions",
  "agreement",
  "agreements",
  "incident",
  "incidents",
  "earthquake",
  "earthquakes",
]);

const TITLE_FUNCTION_WORDS = new Set([
  "a",
  "an",
  "and",
  "at",
  "by",
  "during",
  "for",
  "from",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

const TITLE_ORDINAL_WORDS = new Set([
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
  "ninth",
  "tenth",
]);

export function distinctiveTitleWords(title: string): string[] {
  const words = normalizeEventTitle(title).split(" ").filter(Boolean);
  return [...new Set(words.filter((word) =>
    !/^\p{N}+$/u.test(word)
    && !GENERIC_TITLE_WORDS.has(word)
    && !TITLE_FUNCTION_WORDS.has(word)
    && !TITLE_ORDINAL_WORDS.has(word)
  ))];
}

export type DuplicateEventRecord = {
  id?: string;
  qid?: string;
  title: string;
  year: number;
  lat?: number | null;
  lon?: number | null;
};

export type DuplicateEventMatch<T extends DuplicateEventRecord = DuplicateEventRecord> = {
  event: T;
  reason: "same_normalized_title" | "distinctive_title_word_within_200km";
  sharedWords: string[];
  distanceKm: number | null;
};

function finiteCoord(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** R9 duplicate rule: same year plus exact normalized title, or a shared distinctive word within 200 km. */
export function findDuplicateEvent<T extends DuplicateEventRecord>(
  candidate: DuplicateEventRecord,
  events: readonly T[],
  maxDistanceKm = 200
): DuplicateEventMatch<T> | null {
  const candidateTitle = normalizeEventTitle(candidate.title);
  const candidateWords = new Set(distinctiveTitleWords(candidate.title));
  for (const event of events) {
    if (event.year !== candidate.year) continue;
    const eventTitle = normalizeEventTitle(event.title);
    if (candidateTitle && eventTitle && candidateTitle === eventTitle) {
      return { event, reason: "same_normalized_title", sharedWords: [], distanceKm: null };
    }
    const sharedWords = distinctiveTitleWords(event.title).filter((word) => candidateWords.has(word));
    if (!sharedWords.length) continue;
    if (!finiteCoord(candidate.lat) || !finiteCoord(candidate.lon) || !finiteCoord(event.lat) || !finiteCoord(event.lon)) continue;
    const distanceKm = haversineKm(
      { lat: candidate.lat, lon: candidate.lon },
      { lat: event.lat, lon: event.lon }
    );
    if (distanceKm <= maxDistanceKm) {
      return { event, reason: "distinctive_title_word_within_200km", sharedWords, distanceKm };
    }
  }
  return null;
}

export type CertifiedMixClass = "conflict" | "diplomatic" | "other";

const CONFLICT_P31_CLASSES = new Set([
  "Q178561", // battle
  "Q198", // war
  "Q188055", // siege
]);
const DIPLOMATIC_P31_CLASSES = new Set([
  "Q131569", // treaty
  "Q321839", // agreement
  "Q625994", // convention
]);

/** Mix families are decided only from Wikidata P31 class ids, never from words in the title. */
export function certifiedMixClassForP31(p31: readonly string[]): CertifiedMixClass {
  if (p31.some((qid) => CONFLICT_P31_CLASSES.has(qid))) return "conflict";
  if (p31.some((qid) => DIPLOMATIC_P31_CLASSES.has(qid))) return "diplomatic";
  return "other";
}

export function evaluateCertifiedMixCap(
  rows: readonly CertifiedMixClass[],
  caps = { conflict: 15, diplomatic: 10 }
): RuleResult & { counts: Record<CertifiedMixClass, number> } {
  const counts: Record<CertifiedMixClass, number> = { conflict: 0, diplomatic: 0, other: 0 };
  for (const row of rows) counts[row] += 1;
  if (counts.conflict > caps.conflict) {
    return { ok: false, reason: `mix_cap_conflict_${counts.conflict}_above_${caps.conflict}`, counts };
  }
  if (counts.diplomatic > caps.diplomatic) {
    return { ok: false, reason: `mix_cap_diplomatic_${counts.diplomatic}_above_${caps.diplomatic}`, counts };
  }
  return { ok: true, reason: null, counts };
}

function exactYearPresent(content: string, year: number): boolean {
  const re = new RegExp(`(?<![\\p{L}\\d])${escapeRe(String(Math.abs(year)))}(?![\\p{L}\\d])`, "u");
  return re.test(content);
}

function hintRevealsAnswer(content: string, year: number, placeNames: readonly string[]): boolean {
  return exactYearPresent(content, year) || placeNames.some((place) => place.trim() && containsPhrase(content, place));
}

function pickTimeAnchors(year: number, anchors: readonly CertifiedReferenceAnchor[], placeNames: readonly string[]): CertifiedReferenceAnchor[] {
  const usable = anchors
    .map((anchor) => ({ anchor, gap: Math.abs(year - anchor.year) }))
    .filter((row) => row.gap >= 1 && !hintRevealsAnswer(row.anchor.name, year, placeNames))
    .sort((a, b) => a.gap - b.gap || a.anchor.name.localeCompare(b.anchor.name));
  const chosen: CertifiedReferenceAnchor[] = [];
  const choose = (min: number, max: number) => {
    const unused = usable.filter((row) => !chosen.includes(row.anchor));
    const inRange = unused.find((row) => row.gap >= min && row.gap <= max);
    const fallback = unused[0];
    const picked = inRange ?? fallback;
    if (picked) chosen.push(picked.anchor);
  };
  choose(1, 5); // tier 4 close anchor first
  choose(10, 30); // tier 2 broader anchor
  choose(1, 99999); // tier 5 nearest remaining anchor
  return chosen;
}

function pickPlaceAnchors(
  coords: { lat: number; lon: number },
  year: number,
  anchors: readonly CertifiedReferenceAnchor[],
  placeNames: readonly string[]
): Array<{ anchor: CertifiedReferenceAnchor; km: number }> {
  const usable = anchors
    .map((anchor) => ({ anchor, km: haversineKm(coords, anchor) }))
    .filter((row) => row.km >= 1 && !hintRevealsAnswer(row.anchor.name, year, placeNames))
    .sort((a, b) => a.km - b.km || a.anchor.name.localeCompare(b.anchor.name));
  const chosen: Array<{ anchor: CertifiedReferenceAnchor; km: number }> = [];
  const nearest = usable.find((row) => !chosen.some((x) => x.anchor === row.anchor));
  if (nearest) chosen.push(nearest); // tier 4 nearby anchor
  const farthest = [...usable].reverse().find((row) => !chosen.some((x) => x.anchor === row.anchor));
  if (farthest) chosen.push(farthest); // tier 2 remote anchor
  const remaining = usable.find((row) => !chosen.some((x) => x.anchor === row.anchor));
  if (remaining) chosen.push(remaining); // tier 5 concise distance anchor
  return chosen;
}

function hemisphereLabel(lat: number, lon: number): string {
  const ns = lat >= 0 ? "Northern" : "Southern";
  const ew = lon >= 0 ? "Eastern" : "Western";
  return `${ns} ${ew} Hemisphere`;
}

/**
 * R7 templates. Tier 2/4 use the existing metadata-driven format; tier 5 remains
 * a clue string but never the exact answer year or answer place. Null means too few
 * certified reference anchors exist, which the caller must treat as a drop.
 */
export function buildCertifiedHints(input: {
  year: number;
  lat: number;
  lon: number;
  continent: string;
  anchors: readonly CertifiedReferenceAnchor[];
  placeNames: readonly string[];
}): CandidateHint[] | null {
  const times = pickTimeAnchors(input.year, input.anchors, input.placeNames);
  const places = pickPlaceAnchors({ lat: input.lat, lon: input.lon }, input.year, input.anchors, input.placeNames);
  if (times.length < 3 || places.length < 3) return null;
  const timeMeta = (anchor: CertifiedReferenceAnchor) => ({
    years: Math.abs(input.year - anchor.year),
    direction: anchor.year < input.year ? "after" : "before",
    source: CERTIFIED_ANCHOR_SOURCE,
  });
  const placeMeta = (row: { anchor: CertifiedReferenceAnchor; km: number }) => ({
    km: Math.round(row.km),
    source: CERTIFIED_ANCHOR_SOURCE,
  });
  const [t4, t2, t5] = times;
  const [p4, p2, p5] = places;
  const hints: CandidateHint[] = [
    { tier: 1, type: "when", content: centuryLabel(input.year), metadata: null },
    { tier: 1, type: "where", content: input.continent, metadata: null },
    { tier: 2, type: "when", content: t2.name, metadata: timeMeta(t2) },
    { tier: 2, type: "where", content: p2.anchor.name, metadata: placeMeta(p2) },
    { tier: 3, type: "when", content: decadeLabel(input.year), metadata: null },
    { tier: 3, type: "where", content: hemisphereLabel(input.lat, input.lon), metadata: null },
    { tier: 4, type: "when", content: t4.name, metadata: timeMeta(t4) },
    { tier: 4, type: "where", content: p4.anchor.name, metadata: placeMeta(p4) },
    { tier: 5, type: "when", content: `Within ${Math.abs(input.year - t5.year)} years of ${t5.name}`, metadata: timeMeta(t5) },
    { tier: 5, type: "where", content: `Within ${Math.round(p5.km)} km of ${p5.anchor.name}`, metadata: placeMeta(p5) },
  ];
  hints.sort((a, b) => a.tier - b.tier || a.type.localeCompare(b.type));
  return hints;
}

export function validateCertifiedHints(
  hints: readonly CandidateHint[],
  input: { year: number; placeNames: readonly string[] }
): RuleResult {
  if (hints.length !== 10) return { ok: false, reason: `r7_hint_count_${hints.length}_ne_10` };
  const keys = new Set(hints.map((h) => `${h.type}:${h.tier}`));
  if (keys.size !== 10) return { ok: false, reason: "r7_hint_pairs_not_unique" };
  for (const hint of hints) {
    if (!hint.content.trim()) return { ok: false, reason: `r7_${hint.type}_${hint.tier}_empty` };
    if (hintRevealsAnswer(hint.content, input.year, input.placeNames)) {
      return { ok: false, reason: `r7_${hint.type}_${hint.tier}_reveals_answer` };
    }
    if (/\b(image|picture|photo|shown|depicted|visible|scene)\b/i.test(hint.content)) {
      return { ok: false, reason: `r7_${hint.type}_${hint.tier}_visual_clue` };
    }
    if (hint.type === "when" && (hint.tier === 2 || hint.tier === 4)) {
      const years = hint.metadata?.years;
      if (!(typeof years === "number" && Number.isInteger(years) && years >= 1)) {
        return { ok: false, reason: `r7_when_${hint.tier}_missing_year_gap` };
      }
    }
    if (hint.type === "where" && (hint.tier === 2 || hint.tier === 4)) {
      const km = hint.metadata?.km;
      if (!(typeof km === "number" && Number.isFinite(km) && km >= 1)) {
        return { ok: false, reason: `r7_where_${hint.tier}_missing_distance` };
      }
    }
  }
  return { ok: true, reason: null };
}

/** R6: description is exactly this template and nothing else. */
export function buildCertifiedDescription(input: {
  title: string;
  placeName: string;
  country: string;
  year: number;
}): string {
  return `${input.title}. ${input.placeName}, ${input.country}, ${input.year}.`;
}

function periodText(year: number): string {
  if (year < -800) return "the ancient world";
  if (year < 500) return "the classical ancient period";
  if (year < 1000) return "the early medieval period";
  if (year < 1500) return "the medieval period";
  if (year < 1700) return "the early modern period";
  if (year < 1800) return "the eighteenth-century period";
  if (year < 1900) return "the nineteenth-century period";
  if (year < 1950) return "the early twentieth-century period";
  if (year < 2000) return "the late twentieth-century period";
  return "the early twenty-first-century period";
}

function sceneText(title: string, passage: string): string {
  const evidence = `${title} ${passage}`.toLowerCase();
  if (/earthquake/.test(evidence)) return "earthquake-damaged townscape with collapsed masonry, dust, and debris";
  if (/flood|tsunami/.test(evidence)) return "flood-affected landscape with high water, debris, and overcast skies";
  if (/wildfire|fire\b/.test(evidence)) return "fire-damaged landscape with smoke, embers, and charred vegetation";
  if (/treaty|agreement|accord|convention|pact|conference|declaration/.test(evidence)) return "empty period-correct assembly hall with simple wooden furniture and blank parchment";
  if (/siege/.test(evidence)) return "empty fortified landscape outside historic walls with smoke rising in the distance";
  if (/battle|war|offensive|campaign|invasion|landing/.test(evidence)) return "empty period-correct battlefield landscape with disturbed ground, distant smoke, and dramatic natural light";
  if (/disaster|sinking/.test(evidence)) return "somber disaster landscape with debris, heavy skies, and no human figures";
  return "period-correct landscape shaped by the documented event, with restrained natural detail";
}

function noDigits(value: string): boolean {
  return !/\d/.test(value);
}

function stripDigitsAndNormalize(value: string): string {
  return value.replace(/\d+/g, " ").replace(/\s+/g, " ").trim();
}

/** The only free text, generated deterministically from evidence-passage keywords. */
export function buildCertifiedImagePrompts(input: {
  title: string;
  year: number;
  placeName: string;
  country: string;
  evidencePassage: string;
}): { aiPrompt: string; negativePrompt: string } | null {
  const place = stripDigitsAndNormalize(input.placeName);
  const country = stripDigitsAndNormalize(input.country);
  if (!place || !country) return null;
  const scene = sceneText(input.title, input.evidencePassage);
  const placeText = place.toLowerCase() === country.toLowerCase() ? place : `${place}, ${country}`;
  const aiPrompt = compactWhitespace(
    `Photorealistic historically accurate ${scene} in ${placeText}, correct for ${periodText(input.year)}, natural light, no people, no readable text, no signs, no flags, no anachronistic objects.`
  );
  const negativePrompt = "people, portraits, uniforms, weapons in use, graphic violence, gore, readable text, letters, digits, numbers, signs, logos, flags, watermarks, anachronistic vehicles, anachronistic technology";
  if (!noDigits(aiPrompt) || !noDigits(negativePrompt)) return null;
  if (exactYearPresent(aiPrompt, input.year)) return null;
  return { aiPrompt, negativePrompt };
}
