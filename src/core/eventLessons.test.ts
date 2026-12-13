import { describe, expect, it } from "vitest";
import { RELIABILITY_PLAY_MIN } from "@/core/eventReliability";
import {
  EVENT_LESSONS_MIN_RELIABILITY,
  LESSON_BODY_MAX_CHARS,
  LESSON_BODY_MIN_CHARS,
  isEligibleForLesson,
  validateLessonAgainstEvent,
} from "./eventLessons";
import type { EventLessonDraft, LessonValidationContext } from "./eventLessons";

const CONTEXT: LessonValidationContext = {
  eventYear: 1945,
  placeDisplayName: "Berlin, Germany",
  quoteYears: [1939],
};

const PASSING_BODY =
  "In 1945, the event in Berlin, Germany reshaped Europe. It mattered because civilians, institutions, and borders were changed for decades, and the image clues connect that setting to the aftermath.";

function makeLesson(overrides: Partial<EventLessonDraft> = {}): EventLessonDraft {
  return {
    title: "Reconstruction in 1945",
    body: PASSING_BODY,
    year_explanation: "The year 1945 can be read from the image clues.",
    place_explanation: "The place Berlin, Germany can be read from the setting clues.",
    clue_tags: ["photo_medium", "architecture"],
    era: "earlytwentieth",
    ...overrides,
  };
}

function withoutPlace(text: string): string {
  return text.split("Berlin, Germany").join("the city");
}

function paddedBody(length: number): string {
  return "x".repeat(length);
}

describe("EVENT_LESSONS_MIN_RELIABILITY and isEligibleForLesson", () => {
  it("aliases RELIABILITY_PLAY_MIN", () => {
    expect(EVENT_LESSONS_MIN_RELIABILITY).toBe(RELIABILITY_PLAY_MIN);
  });

  it("uses only the aliased threshold", () => {
    expect(isEligibleForLesson(94)).toBe(false);
    expect(isEligibleForLesson(RELIABILITY_PLAY_MIN)).toBe(true);
    expect(isEligibleForLesson(Number.NaN)).toBe(false);
  });
});

describe("validateLessonAgainstEvent", () => {
  it("accepts a passing lesson", () => {
    expect(validateLessonAgainstEvent(makeLesson(), CONTEXT)).toEqual({ ok: true });
  });

  it("rejects a lesson with a wrong year", () => {
    const result = validateLessonAgainstEvent(
      makeLesson({ body: `${PASSING_BODY} A comparison to 1944 is unsupported.` }),
      CONTEXT,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasons.join(" ")).toContain("1944");
  });

  it("rejects a lesson missing the place display name", () => {
    const result = validateLessonAgainstEvent(
      makeLesson({
        body: withoutPlace(PASSING_BODY),
        place_explanation: withoutPlace(makeLesson().place_explanation),
      }),
      CONTEXT,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasons.join(" ")).toContain("place");
  });

  it("rejects a correct year that appears only in a negated context", () => {
    const noYearBody =
      "The event in Berlin, Germany reshaped Europe. It mattered because civilians, institutions, and borders were changed for decades, and the image clues connect that setting to the aftermath.";
    const result = validateLessonAgainstEvent(
      makeLesson({
        title: "Not in 1945",
        body: noYearBody,
        year_explanation: "The date clues require care.",
      }),
      CONTEXT,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasons.join(" ")).toContain("negated");
  });

  it("rejects an empty title", () => {
    const result = validateLessonAgainstEvent(makeLesson({ title: "   " }), CONTEXT);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasons.join(" ")).toContain("title");
  });

  it.each([
    [LESSON_BODY_MIN_CHARS - 1, false],
    [LESSON_BODY_MIN_CHARS, true],
    [LESSON_BODY_MAX_CHARS, true],
    [LESSON_BODY_MAX_CHARS + 1, false],
  ])("applies exported body length bounds at length %i", (length, expected) => {
    const result = validateLessonAgainstEvent(makeLesson({ body: paddedBody(length) }), CONTEXT);
    expect(result.ok).toBe(expected);
  });

  it("requires year and place explanations", () => {
    const result = validateLessonAgainstEvent(
      makeLesson({ year_explanation: " ", place_explanation: "" }),
      CONTEXT,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reasons.join(" ")).toContain("year explanation");
      expect(result.reasons.join(" ")).toContain("place explanation");
    }
  });

  it("handles 3-digit and 4-digit year edges without treating 99 or 10000 as years", () => {
    const edgeBody =
      "In 1000, the event in Rome, Italy mattered because the quoted comparison year 999 is present in a source. Ordinary counts 99 and 10000 are ignored here. Additional explanation makes the body long enough for the structure check.";
    const lesson = makeLesson({
      title: "Rome in 1000",
      body: edgeBody,
      year_explanation: "The year 1000 can be read from the image clues.",
      place_explanation: "The place Rome, Italy can be read from the setting clues.",
      era: "medieval",
    });
    const ctx: LessonValidationContext = {
      eventYear: 1000,
      placeDisplayName: "Rome, Italy",
      quoteYears: [999],
    };
    expect(validateLessonAgainstEvent(lesson, ctx)).toEqual({ ok: true });
  });

  it("rejects an unquoted 3-digit year", () => {
    const edgeBody =
      "In 1000, the event in Rome, Italy mattered because a comparison year 998 is present without support. Additional explanation makes the body long enough for the structure check and keeps the text coherent.";
    const result = validateLessonAgainstEvent(
      makeLesson({
        title: "Rome in 1000",
        body: edgeBody,
        year_explanation: "The year 1000 can be read from the image clues.",
        place_explanation: "The place Rome, Italy can be read from the setting clues.",
        era: "medieval",
      }),
      { eventYear: 1000, placeDisplayName: "Rome, Italy", quoteYears: [999] },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasons.join(" ")).toContain("998");
  });

  it("handles signed negative years as signed numbers", () => {
    const negativeBody =
      "In −426, the event in Alexandria, Egypt mattered because the source comparison year -530 is present, and the scene geography explains why the place clues point to the harbor city over many generations.";
    const lesson = makeLesson({
      title: "Alexandria in −426",
      body: negativeBody,
      year_explanation: "The year −426 can be read from the image clues.",
      place_explanation: "The place Alexandria, Egypt can be read from the setting clues.",
      era: "ancient",
    });
    const ctx: LessonValidationContext = {
      eventYear: -426,
      placeDisplayName: "Alexandria, Egypt",
      quoteYears: [-530],
    };
    expect(validateLessonAgainstEvent(lesson, ctx)).toEqual({ ok: true });
  });
});
