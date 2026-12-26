// EDQ-REPAIR-CLEAREDTEXT-1226-1013
// Pure rules for constrained title/description text repairs. No I/O here:
// the CLI supplies stored rows and performs network/database access.

import { countIndependentDomains, domainFamily } from "./eventCorrections";

export const TEXT_REPAIR_RUN_ID = "textfix-1226-1013";
export const TEXT_REPAIR_APPLIED_BY = "EDQ-REPAIR-CLEAREDTEXT-1226-1013";
export const TEXT_REPAIR_MAX_CHANGED_CHARS = 200;

export type TextRepairField = "title" | "description";
export type TextRepairSource = { url: string; quote: string };
export type TextRepairEdit = {
  field: TextRepairField;
  find: string;
  replace: string;
  reason: string;
  sources: TextRepairSource[];
};
export type TextRepairProposal = { event_id: string; edits: TextRepairEdit[] };

export type StoredTextRepairEvent = {
  id: string;
  title: string;
  description: string | null;
  event_year: number;
  status: string;
  retired_at: string | null;
  reliability: number;
};

export type TextRepairLogFacts = {
  title: string | null;
  description: string | null;
  event_year: number | null;
  status: string | null;
  retired_at: string | null;
};

export type TextRepairLogEntry = {
  run_id: string;
  action: "applied";
  before: TextRepairLogFacts;
  after: TextRepairLogFacts;
  check_id: null;
  applied_by: string;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEGACY_ERA_RE = new RegExp("\\b(?:BC|BCE)\\b", "i");
const PROPOSAL_KEYS = new Set(["event_id", "edits"]);
const EDIT_KEYS = new Set(["field", "find", "replace", "reason", "sources"]);
const SOURCE_KEYS = new Set(["url", "quote"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

export function domainOfUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

export function independentSourceDomainCount(sources: TextRepairSource[]): number {
  return countIndependentDomains(sources.map((source) => domainFamily(domainOfUrl(source.url))));
}

function quoteWordCount(quote: string): number {
  const trimmed = quote.trim();
  return trimmed === "" ? 0 : trimmed.split(/\s+/).length;
}

function occurrences(haystack: string, needle: string): number {
  if (needle === "") return 0;
  let count = 0;
  let pos = 0;
  for (;;) {
    const found = haystack.indexOf(needle, pos);
    if (found < 0) return count;
    count += 1;
    pos = found + needle.length;
  }
}

function occurrenceStarts(haystack: string, needle: string): number[] {
  const starts: number[] = [];
  let pos = 0;
  for (;;) {
    const found = haystack.indexOf(needle, pos);
    if (found < 0) return starts;
    starts.push(found);
    pos = found + needle.length;
  }
}

function repairMojibake(value: string): string {
  return value
    .replace(/Ã©/g, "é")
    .replace(/Ã¨/g, "è")
    .replace(/Ãª/g, "ê")
    .replace(/Ã¡/g, "á")
    .replace(/Ã /g, "à")
    .replace(/Ã¢/g, "â")
    .replace(/Ã§/g, "ç")
    .replace(/Ã®/g, "î")
    .replace(/Ã¯/g, "ï")
    .replace(/Ã±/g, "ñ")
    .replace(/Ã³/g, "ó")
    .replace(/Ã´/g, "ô")
    .replace(/Ã¶/g, "ö")
    .replace(/Ã¼/g, "ü")
    .replace(/Ã‰/g, "É")
    .replace(/Ãˆ/g, "È")
    .replace(/Ã‡/g, "Ç")
    .replace(/Ã–/g, "Ö")
    .replace(/Ãœ/g, "Ü")
    .replace(/â€™|â€˜/g, "'")
    .replace(/â€œ|â€�|â€/g, '"')
    .replace(/â€“/g, "–")
    .replace(/â€”/g, "—");
}

function canonicalCharacterText(value: string): string {
  return repairMojibake(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[–—]/g, "-")
    .replace(/[\u0027"\-]/g, "")
    .replace(/\p{P}/gu, "");
}

export function isPureCharacterCorruptionFix(find: string, replace: string): boolean {
  if (find === "" || find === replace) return false;
  return canonicalCharacterText(find) === canonicalCharacterText(replace);
}

export function changedTextCost(proposal: TextRepairProposal): number {
  return proposal.edits.reduce((total, edit) => total + edit.find.length + edit.replace.length, 0);
}

export function parseTextRepairProposal(raw: unknown, index: number): { ok: true; proposal: TextRepairProposal } | { ok: false; errors: string[] } {
  const prefix = `proposal[${index}]`;
  if (!isRecord(raw) || !hasOnlyKeys(raw, PROPOSAL_KEYS)) {
    return { ok: false, errors: [`${prefix}: must contain exactly event_id and edits`] };
  }
  const errors: string[] = [];
  if (typeof raw.event_id !== "string" || !UUID_RE.test(raw.event_id)) errors.push(`${prefix}.event_id: missing or not a uuid`);
  if (!Array.isArray(raw.edits) || raw.edits.length === 0) errors.push(`${prefix}.edits: must be a non-empty array`);
  const edits: TextRepairEdit[] = [];
  if (Array.isArray(raw.edits)) {
    for (let i = 0; i < raw.edits.length; i++) {
      const item = raw.edits[i];
      if (!isRecord(item) || !hasOnlyKeys(item, EDIT_KEYS)) {
        errors.push(`${prefix}.edits[${i}]: must contain exactly field, find, replace, reason, sources`);
        continue;
      }
      const edit: TextRepairEdit = {
        field: item.field as TextRepairField,
        find: typeof item.find === "string" ? item.find : "",
        replace: typeof item.replace === "string" ? item.replace : "",
        reason: typeof item.reason === "string" ? item.reason : "",
        sources: [],
      };
      if (item.field !== "title" && item.field !== "description") errors.push(`${prefix}.edits[${i}].field: only title and description may change`);
      if (typeof item.find !== "string" || item.find === "") errors.push(`${prefix}.edits[${i}].find: must be a non-empty string`);
      if (typeof item.replace !== "string") errors.push(`${prefix}.edits[${i}].replace: must be a string`);
      if (typeof item.reason !== "string" || item.reason.trim() === "") errors.push(`${prefix}.edits[${i}].reason: must be a non-empty string`);
      if (!Array.isArray(item.sources)) {
        errors.push(`${prefix}.edits[${i}].sources: must be an array`);
      } else {
        for (let j = 0; j < item.sources.length; j++) {
          const source = item.sources[j];
          if (!isRecord(source) || !hasOnlyKeys(source, SOURCE_KEYS) || typeof source.url !== "string" || typeof source.quote !== "string") {
            errors.push(`${prefix}.edits[${i}].sources[${j}]: must contain exactly url and quote strings`);
            continue;
          }
          edit.sources.push({ url: source.url, quote: source.quote });
        }
      }
      edits.push(edit);
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, proposal: { event_id: raw.event_id as string, edits } };
}

function currentFieldValue(stored: StoredTextRepairEvent, field: TextRepairField): string {
  return field === "title" ? stored.title : stored.description ?? "";
}

export function validateTextRepairProposal(proposal: TextRepairProposal, stored: StoredTextRepairEvent): string[] {
  const errors: string[] = [];
  if (proposal.event_id !== stored.id) errors.push("event_id: does not match stored event id");
  if (!Array.isArray(proposal.edits) || proposal.edits.length === 0) errors.push("edits: must be a non-empty array");

  const intervalsByField: Record<TextRepairField, Array<{ start: number; end: number; index: number }>> = { title: [], description: [] };
  for (let i = 0; i < proposal.edits.length; i++) {
    const edit = proposal.edits[i];
    if (edit.field !== "title" && edit.field !== "description") {
      errors.push(`edit[${i}].field: only title and description may change`);
      continue;
    }
    const current = currentFieldValue(stored, edit.field);
    if (occurrences(current, edit.find) !== 1) errors.push(`edit[${i}].find: must occur exactly once in stored ${edit.field}`);
    if (LEGACY_ERA_RE.test(edit.find) || LEGACY_ERA_RE.test(edit.replace)) errors.push(`edit[${i}]: legacy era notation is not allowed`);

    const starts = occurrenceStarts(current, edit.find);
    if (starts.length === 1) intervalsByField[edit.field].push({ start: starts[0], end: starts[0] + edit.find.length, index: i });

    if (!isPureCharacterCorruptionFix(edit.find, edit.replace)) {
      if (!Array.isArray(edit.sources) || edit.sources.length < 2) errors.push(`edit[${i}].sources: factual edits require at least 2 sources`);
      if (independentSourceDomainCount(edit.sources) < 2) errors.push(`edit[${i}].sources: factual edits require at least 2 independent domains`);
    }
    for (let j = 0; j < edit.sources.length; j++) {
      const source = edit.sources[j];
      if (!/^https?:\/\//i.test(source.url) || domainOfUrl(source.url) === "") errors.push(`edit[${i}].sources[${j}].url: must be a valid http(s) URL`);
      if (source.quote.trim() === "") errors.push(`edit[${i}].sources[${j}].quote: must be non-empty`);
      if (quoteWordCount(source.quote) > 25) errors.push(`edit[${i}].sources[${j}].quote: must be at most 25 words`);
    }
  }

  for (const field of ["title", "description"] as const) {
    const intervals = [...intervalsByField[field]].sort((a, b) => a.start - b.start);
    for (let i = 1; i < intervals.length; i++) {
      if (intervals[i].start < intervals[i - 1].end) {
        errors.push(`edit[${intervals[i].index}]: overlapping edits in ${field} are not allowed`);
      }
    }
  }
  if (changedTextCost(proposal) > TEXT_REPAIR_MAX_CHANGED_CHARS) errors.push("event: total changed text exceeds 200 characters");
  return [...new Set(errors)];
}

export function applyTextRepairProposal(
  stored: StoredTextRepairEvent,
  proposal: TextRepairProposal,
): Pick<StoredTextRepairEvent, "title" | "description" | "event_year"> {
  const errors = validateTextRepairProposal(proposal, stored);
  if (errors.length > 0) throw new Error(errors[0]);
  const out = {
    title: stored.title,
    description: stored.description,
    event_year: stored.event_year,
  };
  for (const field of ["title", "description"] as const) {
    const original = currentFieldValue(stored, field);
    const edits = proposal.edits
      .filter((edit) => edit.field === field)
      .map((edit) => ({ edit, start: original.indexOf(edit.find) }))
      .sort((a, b) => a.start - b.start);
    if (edits.length === 0) continue;
    let cursor = 0;
    let rebuilt = "";
    for (const item of edits) {
      rebuilt += original.slice(cursor, item.start) + item.edit.replace;
      cursor = item.start + item.edit.find.length;
    }
    rebuilt += original.slice(cursor);
    if (field === "title") out.title = rebuilt;
    else out.description = rebuilt;
  }
  return out;
}

function logFacts(input: {
  title: string | null;
  description: string | null;
  event_year: number | null;
  status: string | null;
  retired_at: string | null;
}): TextRepairLogFacts {
  return {
    title: input.title,
    description: input.description,
    event_year: input.event_year,
    status: input.status,
    retired_at: input.retired_at,
  };
}

export function buildTextRepairLogEntry(
  before: StoredTextRepairEvent,
  after: Pick<StoredTextRepairEvent, "title" | "description" | "event_year">,
): TextRepairLogEntry {
  return {
    run_id: TEXT_REPAIR_RUN_ID,
    action: "applied",
    before: logFacts(before),
    after: logFacts({ ...after, status: before.status, retired_at: before.retired_at }),
    check_id: null,
    applied_by: TEXT_REPAIR_APPLIED_BY,
  };
}

export function isTextRepairScopeRow(row: {
  status: string;
  retired_at: string | null;
  reliability: number;
}): boolean {
  return row.status === "validated" && row.retired_at == null && Number(row.reliability) >= 95;
}

export function normalizedPageText(html: string): string {
  const withoutScripts = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return decodeBasicHtmlEntities(withoutScripts).replace(/\s+/g, " ").trim();
}

function decodeBasicHtmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
  };
  return value.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, entity: string) => {
    const lower = entity.toLowerCase();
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

export function quoteFoundInFetchedText(fetchedText: string, quote: string): boolean {
  const normalizedQuote = quote.replace(/\s+/g, " ").trim();
  return fetchedText.includes(quote) || normalizedPageText(fetchedText).includes(normalizedQuote);
}
