import type { VerifyClaim } from "../../../src/core/verifyTypes";
import type { VerifyEvidenceSource } from "../../../src/core/quoteProof";
import { safeFetch } from "./safeFetch";

export type RetrievalHit = {
  url: string;
  title: string;
  text: string;
};

export type RetrievalAdapter = {
  name: string;
  search: (claim: VerifyClaim) => Promise<RetrievalHit[]>;
};

export type AdapterRunStatus = {
  adapter: string;
  ok: boolean;
  status: number;
  latency_ms: number;
  hit_count: number;
  domains: string[];
  error: string | null;
};

export type RetrievalBundle = {
  sources: VerifyEvidenceSource[];
  adapters: AdapterRunStatus[];
};

const WIKIMEDIA_FAMILY_HOSTS = new Set(["wikipedia.org", "wikidata.org", "wikimedia.org", "dbpedia.org"]);
const PROHIBITED_DOMAIN_PARTS = [
  "guess-history.com",
  "digthepast.org",
  "facebook.com",
  "instagram.com",
  "tiktok.com",
  "x.com",
  "twitter.com",
  "reddit.com",
  "quora.com",
  "stackexchange.com",
  "stackoverflow.com",
  "perplexity.ai",
  "openai.com",
  "chatgpt.com",
];

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export async function mapWithConcurrency<T, U>(
  rows: readonly T[],
  concurrency: number,
  mapper: (row: T, index: number) => Promise<U>,
): Promise<U[]> {
  const out = new Array<U>(rows.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, rows.length)) }, async () => {
    while (next < rows.length) {
      const index = next;
      next += 1;
      out[index] = await mapper(rows[index], index);
    }
  });
  await Promise.all(workers);
  return out;
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./u, "").toLowerCase();
  } catch {
    return "";
  }
}

export function registrableDomain(hostname: string): string {
  const host = hostname.replace(/^www\./u, "").toLowerCase();
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 2) return host;
  const lastTwo = parts.slice(-2).join(".");
  const secondLevelPublicSuffixes = new Set([
    "ac.uk",
    "co.uk",
    "gov.uk",
    "org.uk",
    "com.au",
    "net.au",
    "org.au",
    "co.za",
    "org.za",
    "co.jp",
    "or.jp",
    "com.br",
    "com.cn",
    "com.mx",
    "co.in",
  ]);
  const suffixTwo = parts.slice(-2).join(".");
  if (secondLevelPublicSuffixes.has(suffixTwo) && parts.length >= 3) return parts.slice(-3).join(".");
  return lastTwo;
}

export function familyForUrl(url: string): string {
  const domain = registrableDomain(domainOf(url));
  return WIKIMEDIA_FAMILY_HOSTS.has(domain) ? "wikimedia" : domain;
}

function prohibited(url: string): boolean {
  const domain = domainOf(url);
  return PROHIBITED_DOMAIN_PARTS.some((part) => domain === part || domain.endsWith(`.${part}`));
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
}

function normalizeSearchText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function firstSentence(value: string | null, maxChars = 220): string {
  if (!value) return "";
  const compact = value.replace(/\s+/gu, " ").trim();
  if (!compact) return "";
  const match = /^.+?[.!?](?=\s|$)/u.exec(compact);
  let sentence = (match?.[0] ?? compact).trim();
  if (sentence.length > maxChars) {
    sentence = sentence.slice(0, maxChars + 1);
    const lastSpace = sentence.lastIndexOf(" ");
    if (lastSpace > 80) sentence = sentence.slice(0, lastSpace);
  }
  return sentence.trim();
}

const SEARCH_STOPWORDS = new Set([
  "the", "a", "an", "of", "in", "on", "at", "and", "or", "to", "from", "during", "by", "with", "under",
  "opening", "first", "unveiled", "forces", "dramatic", "tension", "pivotal", "day", "efforts", "witnessed",
]);

function contentTokens(value: string): string[] {
  return normalizeSearchText(value)
    .split(" ")
    .filter((token) => token.length >= 3 && !SEARCH_STOPWORDS.has(token) && !/^\d+$/u.test(token));
}

export function scoreWikipediaTitle(candidateTitle: string, claim: VerifyClaim): number {
  const withoutParenthetical = candidateTitle.replace(/\([^)]*\)/gu, " ");
  const candidate = normalizeSearchText(withoutParenthetical);
  const claimText = normalizeSearchText(`${claim.title} ${claim.description ?? ""}`);
  if (!candidate || !claimText) return 0;
  const tokens = [...new Set(contentTokens(withoutParenthetical))];
  const claimTokens = new Set(contentTokens(`${claim.title} ${claim.description ?? ""} ${claim.place ?? ""}`));
  let score = 0;
  if (claimText.includes(candidate)) score += 100;
  for (const token of tokens) {
    if (claimTokens.has(token)) score += token.length >= 6 ? 8 : 5;
  }
  if (tokens.length > 0 && tokens.every((token) => claimTokens.has(token))) score += 30;
  return score;
}

export function scoreWikipediaEvidence(text: string, claim: VerifyClaim): number {
  const normalized = normalizeSearchText(text);
  if (!normalized) return 0;
  let score = 0;
  const tokens = new Set(contentTokens(`${claim.title} ${claim.description ?? ""} ${claim.place ?? ""}`));
  for (const token of tokens) {
    if (normalized.includes(token)) score += token.length >= 6 ? 4 : 2;
  }
  for (const phrase of archiveSearchPhrases(claim).slice(0, 5)) {
    const key = normalizeSearchText(phrase);
    if (key && normalized.includes(key)) score += 12;
  }
  return score;
}

function properNounSequences(text: string): string[] {
  const matches = text.match(/(?<![\p{L}])(?:\p{Lu}[\p{L}\p{M}'’.-]*(?:\s+(?:of|the|de|van|von|der|and)\s+|\s+)){0,2}\p{Lu}[\p{L}\p{M}'’.-]*/gu) ?? [];
  return matches
    .map((match) => match.replace(/[\s.,;:()\[\]{}]+$/u, "").trim())
    .filter((match) => {
      const words = match.split(/\s+/u).filter(Boolean);
      return words.length >= 2 && words.length <= 5 && !SEARCH_STOPWORDS.has(normalizeSearchText(words[0]));
    });
}

function titlePhraseWindows(title: string): string[] {
  const tokens = title
    .split(/\s+/u)
    .map((token) => token.replace(/^[\s"“”'‘’(),.;:!?]+|[\s"“”'‘’(),.;:!?]+$/gu, ""))
    .filter(Boolean);
  const out: string[] = [];
  for (const length of [4, 3, 2]) {
    for (let start = 0; start + length <= tokens.length; start += 1) {
      const window = tokens.slice(start, start + length);
      const first = normalizeSearchText(window[0]);
      const last = normalizeSearchText(window[window.length - 1]);
      if (!first || !last || SEARCH_STOPWORDS.has(first) || SEARCH_STOPWORDS.has(last)) continue;
      const phrase = window.join(" ");
      if (phrase.length >= 5 && contentTokens(phrase).length >= 2) out.push(phrase);
    }
  }
  return out;
}

export function archiveSearchPhrases(claim: VerifyClaim): string[] {
  const ordered = [
    ...properNounSequences(firstSentence(claim.description, 320)),
    ...titlePhraseWindows(claim.title),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const phrase of ordered) {
    const cleaned = phrase.replace(/[\s.,;:()\[\]{}]+$/u, "").trim();
    const key = normalizeSearchText(cleaned);
    if (!key || seen.has(key) || cleaned.length > 90) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= 8) break;
  }
  return out;
}

export function archivePrimaryPhrases(claim: VerifyClaim): string[] {
  const title = normalizeSearchText(claim.title);
  const place = normalizeSearchText(claim.place ?? "");
  const broadContextPattern = /\b(?:empire|kingdom|republic|united states|england|france|japan|china|india|city)\b/u;
  return archiveSearchPhrases(claim).filter((phrase) => {
    const normalized = normalizeSearchText(phrase);
    if (!normalized) return false;
    if (!title.includes(normalized) && broadContextPattern.test(normalized)) return false;
    if (!title.includes(normalized) && normalized.length >= 4 && place.includes(normalized)) return false;
    return true;
  }).slice(0, 4);
}

const ARCHIVE_CONTEXT_TOKENS = new Set([
  "empire", "kingdom", "republic", "country", "united", "states", "city", "province",
  "roman", "byzantine", "persian", "sassanian", "sasanian", "american", "british", "english",
  "french", "spanish", "ottoman", "russian", "german", "italian", "european", "japanese", "chinese",
  "battle", "siege", "treaty", "revolt", "rebellion", "scandal", "earthquake", "hurricane", "credit", "war",
]);

function foldDiacritics(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/gu, "");
}

export function archiveInsideQueries(claim: VerifyClaim): string[] {
  const phrases = archivePrimaryPhrases(claim);
  const rare: Array<{ word: string; key: string }> = [];
  const seenRare = new Set<string>();
  for (const phrase of phrases) {
    for (const match of phrase.match(/[\p{L}\p{M}][\p{L}\p{M}'’.-]*/gu) ?? []) {
      const word = match.replace(/^['’-]+|['’-]+$/gu, "");
      const key = normalizeSearchText(word);
      if (key.length < 6 || SEARCH_STOPWORDS.has(key) || ARCHIVE_CONTEXT_TOKENS.has(key) || seenRare.has(key)) continue;
      seenRare.add(key);
      rare.push({ word, key });
    }
  }
  rare.sort((a, b) => b.key.length - a.key.length);
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (query: string) => {
    const cleaned = query.replace(/[\s.,;:()\[\]{}]+$/u, "").replace(/\s+/gu, " ").trim();
    const key = cleaned.normalize("NFKC").toLowerCase();
    if (!cleaned || !normalizeSearchText(cleaned) || seen.has(key)) return;
    seen.add(key);
    out.push(cleaned);
  };
  for (const row of rare.slice(0, 1)) push(row.word);
  for (const phrase of phrases) {
    push(phrase);
    const folded = foldDiacritics(phrase);
    if (folded !== phrase) push(folded);
  }
  return out.slice(0, 5);
}

function archiveSnippetScore(snippet: string, claim: VerifyClaim): number {
  const cleaned = cleanArchiveSnippet(snippet);
  const normalized = normalizeSearchText(cleaned);
  if (normalized.length < 12) return 0;
  let score = 0;
  const claimTokens = new Set(contentTokens(`${claim.title} ${claim.description ?? ""} ${claim.place ?? ""}`));
  for (const token of claimTokens) {
    if (normalized.includes(token)) score += token.length >= 6 ? 8 : 4;
  }
  for (const phrase of archivePrimaryPhrases(claim)) {
    const key = normalizeSearchText(phrase);
    if (key && normalized.includes(key)) score += 18;
  }
  score += Math.min(10, Math.floor(cleaned.length / 100) * 2);
  const dashCount = (cleaned.match(/[—–]/gu) ?? []).length;
  if (dashCount >= 2) score -= dashCount * 10;
  if (/\b\d{3,4}\s*[-–—]\s*\d{3,4}\b/u.test(cleaned)) score -= 12;
  const letters = cleaned.match(/\p{L}/gu) ?? [];
  const uppercase = cleaned.match(/\p{Lu}/gu) ?? [];
  if (letters.length >= 30 && uppercase.length / letters.length > 0.55) score -= 12;
  return score;
}

export function selectArchiveInsideSnippets(candidates: readonly string[], claim: VerifyClaim, max = 6): string[] {
  const rows: Array<{ snippet: string; normalized: string; score: number; index: number }> = [];
  const seen = new Set<string>();
  candidates.forEach((raw, index) => {
    const snippet = cleanArchiveSnippet(cleanText(raw));
    const normalized = normalizeSearchText(snippet);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    const score = archiveSnippetScore(snippet, claim);
    if (score <= 4) return;
    rows.push({ snippet, normalized, score, index });
  });
  rows.sort((a, b) => b.score - a.score || a.index - b.index);
  const selected: Array<{ snippet: string; normalized: string }> = [];
  for (const row of rows) {
    if (selected.some((other) => other.normalized.includes(row.normalized) || row.normalized.includes(other.normalized))) continue;
    selected.push(row);
    if (selected.length >= max) break;
  }
  return selected.map((row) => row.snippet);
}

export function buildArchiveOrQuery(phrases: readonly string[]): string {
  const seen = new Set<string>();
  const clauses: string[] = [];
  for (const phrase of phrases) {
    const cleaned = phrase.replace(/["\r\n]+/gu, " ").replace(/\s+/gu, " ").trim();
    const key = normalizeSearchText(cleaned);
    if (!cleaned || seen.has(key)) continue;
    seen.add(key);
    clauses.push(`"${cleaned}"`);
  }
  return clauses.length > 0 ? `(${clauses.join(" OR ")}) AND mediatype:texts` : "mediatype:texts";
}

export function cleanArchiveSnippet(value: string): string {
  return value.replace(/<[^>]+>/gu, "").replace(/\s+/gu, " ").trim();
}

export function wikipediaSearchQueries(claim: VerifyClaim): string[] {
  const queries: string[] = [`${claim.title} ${claim.year}`];
  const descriptionSentence = firstSentence(claim.description);
  if (descriptionSentence) queries.push(descriptionSentence);
  if (claim.place) queries.push(`${claim.title} ${claim.place}`);
  const keyPhrase = archiveSearchPhrases(claim)[0];
  if (keyPhrase) queries.push(`${keyPhrase} ${claim.year}`);
  queries.push(claim.title);
  return [...new Set(queries.map((query) => query.trim()).filter(Boolean))].slice(0, 5);
}


export function bestWindow(text: string, claim: VerifyClaim, maxChars = 3500): string {
  const compact = text.replace(/\s+/gu, " ").trim();
  if (compact.length <= maxChars) return compact;
  const tokens = new Set(contentTokens(`${claim.title} ${claim.description ?? ""} ${claim.place ?? ""}`));
  const phrases = archivePrimaryPhrases(claim).map((phrase) => normalizeSearchText(phrase)).filter(Boolean);
  const yearNeedle = String(Math.abs(claim.year));
  const scoreAt = (start: number): number => {
    const normalized = normalizeSearchText(compact.slice(start, start + maxChars));
    let score = 0;
    for (const token of tokens) {
      if (normalized.includes(token)) score += token.length >= 6 ? 5 : 2;
    }
    for (const phrase of phrases) {
      if (normalized.includes(phrase)) score += 14;
    }
    if (normalized.includes(yearNeedle)) score += 3;
    return score;
  };
  const step = Math.max(200, Math.floor(maxChars / 2));
  let bestStart = 0;
  let bestScore = -1;
  for (let start = 0; start < compact.length; start += step) {
    const score = scoreAt(start);
    if (score > bestScore) {
      bestScore = score;
      bestStart = start;
    }
    if (start + maxChars >= compact.length) break;
  }
  return compact.slice(bestStart, bestStart + maxChars).trim();
}

function wikidataTimeYear(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const time = (value as { time?: unknown }).time;
  if (typeof time !== "string") return null;
  const match = /^([+-])(\d+)-/u.exec(time);
  if (!match) return null;
  const magnitude = Number(match[2]);
  if (!Number.isFinite(magnitude)) return null;
  return match[1] === "-" ? -magnitude : magnitude;
}

function wikidataFacts(entity: unknown): string {
  if (!entity || typeof entity !== "object") return "";
  const claims = (entity as { claims?: unknown }).claims;
  if (!claims || typeof claims !== "object") return "";
  const rows = claims as Record<string, unknown>;
  const years: number[] = [];
  for (const prop of ["P585", "P580", "P571"]) {
    for (const claimRow of asArray(rows[prop])) {
      const mainsnak = (claimRow as { mainsnak?: unknown }).mainsnak;
      const datavalue = mainsnak && typeof mainsnak === "object" ? (mainsnak as { datavalue?: unknown }).datavalue : null;
      const value = datavalue && typeof datavalue === "object" ? (datavalue as { value?: unknown }).value : null;
      const year = wikidataTimeYear(value);
      if (year !== null) years.push(year);
    }
  }
  const coordinates: string[] = [];
  for (const claimRow of asArray(rows.P625)) {
    const mainsnak = (claimRow as { mainsnak?: unknown }).mainsnak;
    const datavalue = mainsnak && typeof mainsnak === "object" ? (mainsnak as { datavalue?: unknown }).datavalue : null;
    const value = datavalue && typeof datavalue === "object" ? (datavalue as { value?: unknown }).value : null;
    if (value && typeof value === "object") {
      const lat = (value as { latitude?: unknown }).latitude;
      const lon = (value as { longitude?: unknown }).longitude;
      if (typeof lat === "number" && typeof lon === "number") coordinates.push(`${lat}, ${lon}`);
    }
  }
  const bits: string[] = [];
  if (years.length > 0) bits.push(`Wikidata year statements: ${[...new Set(years)].join(", ")}.`);
  if (coordinates.length > 0) bits.push(`Wikidata coordinate statements: ${coordinates[0]}.`);
  return bits.join(" ");
}

export function wikipediaExtractsApiUrl(lang: string, pageIds: readonly string[]): string {
  const limit = Math.max(1, pageIds.length);
  return `https://${lang}.wikipedia.org/w/api.php?action=query&prop=extracts%7Cpageprops%7Cinfo&inprop=url&explaintext=1&exintro=1&exlimit=${limit}&format=json&redirects=1&pageids=${encodeURIComponent(pageIds.join("|"))}`;
}

async function wikipediaSearchInLanguage(claim: VerifyClaim, lang: string): Promise<RetrievalHit[]> {
  const queries = wikipediaSearchQueries(claim);
  const candidates: Array<{ pageid: string; title: string; queryIndex: number; rank: number }> = [];
  const seenPageIds = new Set<string>();
  let lastStatus = 0;
  const searchRows = await mapWithConcurrency(queries, 3, async (query, queryIndex) => {
    const url = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=3&utf8=1&srsearch=${encodeURIComponent(query)}`;
    const result = await safeFetch(url);
    return { queryIndex, result };
  });
  for (const { queryIndex, result } of searchRows) {
    lastStatus = result.status || lastStatus;
    if (!result.ok) continue;
    const body = parseJson(result.text);
    const rows = asArray(body && typeof body === "object" ? (body as { query?: { search?: unknown } }).query?.search : []);
    for (const [rank, row] of rows.entries()) {
      const pageid = (row as { pageid?: unknown }).pageid;
      const title = cleanText((row as { title?: unknown }).title);
      if (typeof pageid !== "number" || seenPageIds.has(String(pageid))) continue;
      seenPageIds.add(String(pageid));
      candidates.push({ pageid: String(pageid), title, queryIndex, rank });
    }
  }
  if (candidates.length === 0) return [];
  candidates.sort((a, b) => (
    scoreWikipediaTitle(b.title, claim) - scoreWikipediaTitle(a.title, claim) ||
    a.queryIndex - b.queryIndex ||
    a.rank - b.rank
  ));
  const pageIds = candidates.slice(0, 4).map((row) => row.pageid);

  const extractUrl = wikipediaExtractsApiUrl(lang, pageIds);
  const extractResult = await safeFetch(extractUrl);
  if (!extractResult.ok) return [];
  const body = parseJson(extractResult.text);
  const pages = body && typeof body === "object" ? (body as { query?: { pages?: unknown } }).query?.pages : null;
  if (!pages || typeof pages !== "object") return [];
  const pageEntries = Object.entries(pages as Record<string, unknown>);
  const scoredRows = await mapWithConcurrency(pageEntries, 4, async ([pageid, page]) => {
    const row = page as {
      title?: unknown;
      extract?: unknown;
      fullurl?: unknown;
      pageprops?: { wikibase_item?: unknown };
    };
    const title = cleanText(row.title);
    const extract = cleanText(row.extract).slice(0, 6000);
    const url = typeof row.fullurl === "string" ? row.fullurl : "";
    if (!title || !extract || !url) return null;
    let facts = "";
    const qid = typeof row.pageprops?.wikibase_item === "string" ? row.pageprops.wikibase_item : "";
    if (qid) {
      const wd = await safeFetch(`https://www.wikidata.org/wiki/Special:EntityData/${encodeURIComponent(qid)}.json`);
      const wdBody = wd.ok ? parseJson(wd.text) : null;
      const entities = wdBody && typeof wdBody === "object" ? (wdBody as { entities?: unknown }).entities : null;
      const entity = entities && typeof entities === "object" ? (entities as Record<string, unknown>)[qid] : null;
      facts = wikidataFacts(entity);
    }
    const initialRank = candidates.findIndex((candidate) => candidate.pageid === pageid);
    return {
      hit: { url, title, text: `${extract}${facts ? ` ${facts}` : ""}` },
      evidenceScore: scoreWikipediaEvidence(`${title} ${extract}`, claim),
      initialRank: initialRank < 0 ? 999 : initialRank,
    };
  });
  const scoredHits = scoredRows.filter((row): row is { hit: RetrievalHit; evidenceScore: number; initialRank: number } => row !== null);
  scoredHits.sort((a, b) => b.evidenceScore - a.evidenceScore || a.initialRank - b.initialRank);
  void lastStatus;
  return scoredHits.slice(0, 2).map((row) => row.hit);
}

export const wikimediaAdapter: RetrievalAdapter = {
  name: "wikimedia",
  async search(claim) {
    const english = await wikipediaSearchInLanguage(claim, "en");
    if (english.length > 0) return english;
    for (const lang of ["fr", "de", "es"]) {
      const rows = await wikipediaSearchInLanguage(claim, lang);
      if (rows.length > 0) return rows;
    }
    return [];
  },
};

export type ArchiveDoc = {
  identifier?: unknown;
  title?: unknown;
  date?: unknown;
  description?: unknown;
};

export function rankArchiveSearchDocs<T extends ArchiveDoc>(docs: readonly T[], claim: VerifyClaim, limit = 4): T[] {
  const rows: Array<{ doc: T; score: number; index: number }> = [];
  const seenTitles = new Set<string>();
  const claimTokens = new Set(contentTokens(`${claim.title} ${claim.description ?? ""} ${claim.place ?? ""}`));
  const eventTitle = normalizeSearchText(claim.title);
  const phrases = archivePrimaryPhrases(claim).map((phrase) => normalizeSearchText(phrase)).filter(Boolean);
  docs.forEach((doc, index) => {
    const title = cleanText(doc.title);
    const normalizedTitle = normalizeSearchText(title);
    const dedupeKey = normalizedTitle || normalizeSearchText(cleanText(doc.identifier));
    if (!dedupeKey || seenTitles.has(dedupeKey)) return;
    seenTitles.add(dedupeKey);
    let score = 0;
    if (eventTitle && normalizedTitle.includes(eventTitle)) score += 100;
    for (const phrase of phrases) {
      if (normalizedTitle.includes(phrase)) score += 80;
    }
    for (const token of claimTokens) {
      if (normalizedTitle.includes(token)) score += token.length >= 6 ? 6 : 3;
    }
    rows.push({ doc, score, index });
  });
  rows.sort((a, b) => b.score - a.score || a.index - b.index);
  return rows.slice(0, limit).map((row) => row.doc);
}

function archiveTextCandidate(files: unknown, identifier: string): string | null {
  for (const file of asArray(files)) {
    const name = (file as { name?: unknown }).name;
    if (typeof name !== "string") continue;
    if (name.endsWith("_djvu.txt") || name === `${identifier}.txt`) return name;
  }
  for (const file of asArray(files)) {
    const name = (file as { name?: unknown }).name;
    if (typeof name === "string" && name.endsWith(".txt") && !name.includes("sqlite")) return name;
  }
  return null;
}

async function archiveInsidePassages(identifier: string, metadataBody: unknown, claim: VerifyClaim): Promise<string[]> {
  if (!metadataBody || typeof metadataBody !== "object") return [];
  const row = metadataBody as Record<string, unknown>;
  const host = cleanText(row.d1) || cleanText(row.d2);
  const dir = cleanText(row.dir);
  if (!host || !dir) return [];
  const candidates: string[] = [];
  for (const phrase of archiveInsideQueries(claim)) {
    const cleaned = phrase.replace(/["\r\n]+/gu, " ").trim();
    if (!cleaned) continue;
    const query = cleaned.includes(" ") ? `"${cleaned}"` : cleaned;
    const insideUrl = `https://${host}/fulltext/inside.php?item_id=${encodeURIComponent(identifier)}&doc=${encodeURIComponent(identifier)}&path=${encodeURIComponent(dir)}&q=${encodeURIComponent(query)}`;
    const result = await safeFetch(insideUrl, { timeoutMs: 8000 });
    if (!result.ok) continue;
    const body = parseJson(result.text);
    const matches = asArray(body && typeof body === "object" ? (body as { matches?: unknown }).matches : []);
    candidates.push(...matches
      .map((match) => cleanArchiveSnippet(cleanText((match as { text?: unknown }).text)))
      .filter((snippet) => snippet.length >= 12)
      .slice(0, 8));
    if (selectArchiveInsideSnippets(candidates, claim, 4).length >= 4) break;
  }
  return selectArchiveInsideSnippets(candidates, claim, 8);
}

export function archiveEvidenceText(title: string, description: string, passages: readonly string[] = []): string {
  const base = `${title}. ${description}`.trim();
  if (passages.length === 0) return base;
  return [base, "Matched passages:", ...passages].join(String.fromCharCode(10)).trim();
}

export const internetArchiveAdapter: RetrievalAdapter = {
  name: "internet_archive",
  async search(claim) {
    const phrases = archiveSearchPhrases(claim);
    const primaryQueries = archivePrimaryPhrases(claim).map((phrase) => {
      const cleaned = phrase.replace(/["\r\n]+/gu, " ").replace(/\s+/gu, " ").trim();
      return `"${cleaned}" AND mediatype:texts`;
    });
    const fallbackQuery = phrases.length > 0 ? buildArchiveOrQuery(phrases) : `${claim.title} ${claim.year} ${claim.place ?? ""} AND mediatype:texts`;
    if (!primaryQueries.includes(fallbackQuery)) primaryQueries.push(fallbackQuery);
    let docs: ArchiveDoc[] = [];
    for (const query of primaryQueries) {
      const searchUrl = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(query)}&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=date&fl%5B%5D=description&rows=5&output=json`;
      const search = await safeFetch(searchUrl);
      if (!search.ok) continue;
      const body = parseJson(search.text);
      docs = asArray(body && typeof body === "object" ? (body as { response?: { docs?: unknown } }).response?.docs : []) as ArchiveDoc[];
      if (docs.length > 0) break;
    }
    if (docs.length === 0) return [];
    const rankedDocs = rankArchiveSearchDocs(docs, claim, 3);
    const hitRows = await mapWithConcurrency(rankedDocs, 3, async (doc, docIndex) => {
      const identifier = typeof doc.identifier === "string" ? doc.identifier : "";
      if (!identifier) return null;
      const title = cleanText(doc.title) || identifier;
      const metadataUrl = `https://archive.org/metadata/${encodeURIComponent(identifier)}`;
      const metadata = await safeFetch(metadataUrl);
      if (!metadata.ok) return null;
      const metadataBody = parseJson(metadata.text);
      const files = metadataBody && typeof metadataBody === "object" ? (metadataBody as { files?: unknown }).files : [];
      const fileName = archiveTextCandidate(files, identifier);
      let text = "";
      let url = `https://archive.org/details/${encodeURIComponent(identifier)}`;
      const passages = await archiveInsidePassages(identifier, metadataBody, claim);
      if (passages.length > 0) {
        const description = Array.isArray(doc.description) ? cleanText(doc.description[0]) : cleanText(doc.description);
        text = archiveEvidenceText(title, description, passages);
      }
      if (!text && fileName) {
        const downloadUrl = `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(fileName)}`;
        const download = await safeFetch(downloadUrl, { headers: { Range: "bytes=0-1400000" } });
        if (download.ok && download.text.length > 500) {
          text = download.text;
          url = downloadUrl;
        }
      }
      if (!text) {
        const description = Array.isArray(doc.description) ? cleanText(doc.description[0]) : cleanText(doc.description);
        text = archiveEvidenceText(title, description);
      }
      if (text.length <= 80) return null;
      const evidenceScore = scoreWikipediaEvidence(`${title} ${text}`, claim) + (passages.length > 0 ? 30 : 0);
      return { hit: { url, title, text }, score: evidenceScore, index: docIndex };
    });
    const hits = hitRows.filter((row): row is { hit: RetrievalHit; score: number; index: number } => row !== null);
    hits.sort((a, b) => b.score - a.score || a.index - b.index);
    return hits.slice(0, 2).map((row) => row.hit);
  },
};

function reconstructOpenAlexAbstract(index: unknown): string {
  if (!index || typeof index !== "object" || Array.isArray(index)) return "";
  const positions: Array<[number, string]> = [];
  for (const [word, places] of Object.entries(index as Record<string, unknown>)) {
    for (const place of asArray(places)) {
      if (typeof place === "number") positions.push([place, word]);
    }
  }
  return positions.sort((a, b) => a[0] - b[0]).map((row) => row[1]).join(" ");
}

function openAlexWorkText(work: Record<string, unknown>): string {
  const title = cleanText(work.title ?? work.display_name);
  const abstract = reconstructOpenAlexAbstract(work.abstract_inverted_index);
  const year = typeof work.publication_year === "number" ? `Publication year: ${work.publication_year}.` : "";
  const host = work.primary_location && typeof work.primary_location === "object"
    ? cleanText(((work.primary_location as Record<string, unknown>).source as Record<string, unknown> | null)?.display_name)
    : "";
  return [title, year, host ? `Host venue: ${host}.` : "", abstract].filter(Boolean).join(" ").trim();
}

export const openAlexAdapter: RetrievalAdapter = {
  name: "openalex",
  async search(claim) {
    const query = `${claim.title} ${claim.year} ${claim.place ?? ""}`;
    const url = `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=5`;
    const result = await safeFetch(url);
    if (!result.ok) return [];
    const body = parseJson(result.text);
    const works = asArray(body && typeof body === "object" ? (body as { results?: unknown }).results : []);
    const rows = await mapWithConcurrency(works, 2, async (row) => {
      if (!row || typeof row !== "object") return null;
      const work = row as Record<string, unknown>;
      const workId = typeof work.id === "string" ? work.id.split("/").pop() ?? "" : "";
      if (!workId) return null;
      const apiUrl = `https://api.openalex.org/works/${encodeURIComponent(workId)}`;
      const detail = await safeFetch(apiUrl);
      const detailBody = detail.ok ? parseJson(detail.text) : null;
      const detailWork = detailBody && typeof detailBody === "object" ? (detailBody as Record<string, unknown>) : work;
      const text = openAlexWorkText(detailWork);
      const title = cleanText(detailWork.title ?? detailWork.display_name) || "OpenAlex work";
      return text.length > 40 ? { url: apiUrl, title, text } : null;
    });
    return rows.filter((row): row is RetrievalHit => row !== null).slice(0, 2);
  },
};

export const RETRIEVAL_ADAPTERS: readonly RetrievalAdapter[] = [wikimediaAdapter, internetArchiveAdapter, openAlexAdapter];

async function runAdapter(adapter: RetrievalAdapter, claim: VerifyClaim): Promise<{ status: AdapterRunStatus; hits: RetrievalHit[] }> {
  const started = Date.now();
  try {
    const hits = await adapter.search(claim);
    const usable = hits.filter((hit) => hit.url.startsWith("https://") && !prohibited(hit.url) && hit.text.trim().length > 0);
    return {
      status: {
        adapter: adapter.name,
        ok: true,
        status: 200,
        latency_ms: Date.now() - started,
        hit_count: usable.length,
        domains: [...new Set(usable.map((hit) => domainOf(hit.url)).filter(Boolean))],
        error: null,
      },
      hits: usable,
    };
  } catch (error) {
    return {
      status: {
        adapter: adapter.name,
        ok: false,
        status: 0,
        latency_ms: Date.now() - started,
        hit_count: 0,
        domains: [],
        error: error instanceof Error ? error.message.slice(0, 80) : "adapter_error",
      },
      hits: [],
    };
  }
}

export async function retrieveEvidence(claim: VerifyClaim, adapters: readonly RetrievalAdapter[] = RETRIEVAL_ADAPTERS): Promise<RetrievalBundle> {
  const statuses: AdapterRunStatus[] = [];
  const allHits: RetrievalHit[] = [];
  const runs = await Promise.all(adapters.map((adapter) => runAdapter(adapter, claim)));
  for (const run of runs) {
    statuses.push(run.status);
    allHits.push(...run.hits.slice(0, 2));
  }
  const sources: VerifyEvidenceSource[] = [];
  const seenUrls = new Set<string>();
  for (const hit of allHits) {
    if (sources.length >= 6) break;
    if (seenUrls.has(hit.url)) continue;
    seenUrls.add(hit.url);
    const domain = registrableDomain(domainOf(hit.url));
    sources.push({
      id: `S${sources.length + 1}`,
      url: hit.url,
      domain,
      family: familyForUrl(hit.url),
      text: bestWindow(hit.text, claim, 3500),
      lang: "en",
    });
  }
  return { sources, adapters: statuses };
}
