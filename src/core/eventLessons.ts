// LRN-BUILD-UNATTENDEDBATCH-1213-977-D
// Pure owner module for event-lesson draft eligibility and mechanical
// contradiction validation. No I/O, database access, generation, or pipeline
// behavior lives here.

import { RELIABILITY_PLAY_MIN } from "@/core/eventReliability";
import type { ClueTag } from "./clueTaxonomy";
import type { EraId } from "./eraRegionVocabulary";

export const EVENT_LESSONS_MIN_RELIABILITY = RELIABILITY_PLAY_MIN;

export const LESSON_BODY_MIN_CHARS = 120;
export const LESSON_BODY_MAX_CHARS = 2000;
export const LESSON_NEGATION_PREFIX_CHARS = 80;
export const LESSON_NEGATION_SUFFIX_CHARS = 40;

export type EventLessonDraft = {
  title: string;
  body: string;
  year_explanation: string;
  place_explanation: string;
  clue_tags: ClueTag[];
  era: EraId;
};

export type LessonValidationContext = {
  eventYear: number;
  placeDisplayName: string;
  quoteYears: number[];
};

export type LessonValidationResult =
  | { ok: true }
  | { ok: false; reasons: string[] };

export function isEligibleForLesson(reliability: number): boolean {
  return Number.isFinite(reliability) && reliability >= EVENT_LESSONS_MIN_RELIABILITY;
}

type YearOccurrence = {
  value: number;
  start: number;
  end: number;
};

const YEAR_LIKE_RE = /(?<!\d)([−-]?\d{3,4})(?!\d)/g;
const NEGATION_OR_INCORRECTNESS_RE =
  /\b(?:not|never|no|incorrect|wrong|false|except|excluding)\b|\bruled\s+out\b|n't\b/i;

function parseYearToken(token: string): number {
  return Number.parseInt(token.replace("−", "-"), 10);
}

function extractYearOccurrences(text: string): YearOccurrence[] {
  const occurrences: YearOccurrence[] = [];
  for (const match of text.matchAll(YEAR_LIKE_RE)) {
    const token = match[1];
    const start = match.index ?? 0;
    occurrences.push({
      value: parseYearToken(token),
      start,
      end: start + token.length,
    });
  }
  return occurrences;
}

function lessonText(lesson: EventLessonDraft): string {
  return [
    lesson.title,
    lesson.body,
    lesson.year_explanation,
    lesson.place_explanation,
  ].join("\n");
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9";
}

function smallYearOccurrences(text: string, eventYear: number): Omit<YearOccurrence, "value">[] {
  const absYear = Math.abs(eventYear);
  const absText = String(absYear);
  const variants = eventYear < 0 ? [`-${absText}`, `−${absText}`] : [absText];
  const occurrences: Omit<YearOccurrence, "value">[] = [];

  for (const variant of variants) {
    let searchFrom = 0;
    while (searchFrom <= text.length) {
      const start = text.indexOf(variant, searchFrom);
      if (start === -1) break;
      const end = start + variant.length;
      const before = text[start - 1];
      const after = text[end];
      const negativeSignBefore =
        eventYear >= 0 &&
        (before === "-" || before === "−") &&
        !isDigit(text[start - 2]);
      if (!isDigit(before) && !isDigit(after) && !negativeSignBefore) {
        occurrences.push({ start, end });
      }
      searchFrom = start + variant.length;
    }
  }

  return occurrences;
}

function eventYearOccurrences(text: string, eventYear: number): Omit<YearOccurrence, "value">[] {
  const extracted = extractYearOccurrences(text).filter((occurrence) => occurrence.value === eventYear);
  if (extracted.length > 0) return extracted;
  const absYear = Math.abs(eventYear);
  if (absYear >= 100 && absYear <= 9999) return [];
  return smallYearOccurrences(text, eventYear);
}

function isNegatedYearOccurrence(
  text: string,
  occurrence: Omit<YearOccurrence, "value">,
): boolean {
  const prefixStart = Math.max(0, occurrence.start - LESSON_NEGATION_PREFIX_CHARS);
  const prefix = text.slice(prefixStart, occurrence.start);
  const prefixBoundary = Math.max(
    prefix.lastIndexOf("."),
    prefix.lastIndexOf("!"),
    prefix.lastIndexOf("?"),
    prefix.lastIndexOf("\n"),
  );
  const clausePrefix = prefixBoundary >= 0 ? prefix.slice(prefixBoundary + 1) : prefix;

  const suffixEnd = Math.min(text.length, occurrence.end + LESSON_NEGATION_SUFFIX_CHARS);
  const suffix = text.slice(occurrence.end, suffixEnd);
  const suffixBoundary = suffix.search(/[.!?\n]/);
  const clauseSuffix = suffixBoundary >= 0 ? suffix.slice(0, suffixBoundary) : suffix;

  return (
    NEGATION_OR_INCORRECTNESS_RE.test(clausePrefix) ||
    NEGATION_OR_INCORRECTNESS_RE.test(clauseSuffix)
  );
}

/**
 * Applies exactly the four mechanical lesson-contradiction checks from the
 * plan: year-like-number consistency, required year/place presence, the
 * negation-window heuristic, and required structure. Pipeline silent-drop or
 * audit behavior is intentionally outside this pure module.
 */
export function validateLessonAgainstEvent(
  lesson: EventLessonDraft,
  ctx: LessonValidationContext,
): LessonValidationResult {
  const text = lessonText(lesson);
  const reasons: string[] = [];
  const allowedYears = new Set([ctx.eventYear, ...ctx.quoteYears]);

  for (const occurrence of extractYearOccurrences(text)) {
    if (!allowedYears.has(occurrence.value)) {
      reasons.push(`year-like number ${occurrence.value} is not the event year or a quote year`);
    }
  }

  const correctYearOccurrences = eventYearOccurrences(text, ctx.eventYear);
  if (correctYearOccurrences.length === 0) {
    reasons.push("event year missing from lesson text");
  }
  if (!text.includes(ctx.placeDisplayName)) {
    reasons.push("place display name missing from lesson text");
  }

  if (
    correctYearOccurrences.length > 0 &&
    correctYearOccurrences.every((occurrence) => isNegatedYearOccurrence(text, occurrence))
  ) {
    reasons.push("event year appears only in a negated or incorrectness context");
  }

  if (lesson.title.trim().length === 0) {
    reasons.push("title is empty");
  }
  const bodyLength = lesson.body.trim().length;
  if (bodyLength < LESSON_BODY_MIN_CHARS || bodyLength > LESSON_BODY_MAX_CHARS) {
    reasons.push("body length outside exported bounds");
  }
  if (lesson.year_explanation.trim().length === 0) {
    reasons.push("year explanation missing");
  }
  if (lesson.place_explanation.trim().length === 0) {
    reasons.push("place explanation missing");
  }

  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}
