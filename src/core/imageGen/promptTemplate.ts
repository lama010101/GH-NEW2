// EDQ-BUILD-ADMINGEN-1122-815 — shared prompt template for the admin image
// generator. ONE style for ALL eras (CTO ruling): documentary-photograph
// wording with era-appropriate lighting/clothing/signage constraints.
// Pure module — no I/O, safe to import from client and server code.

export const GENERATOR_POSITIVE_TEMPLATE =
  "Photorealistic documentary photograph of {title}, {year}, {location}. " +
  "Scene brief: {visual_brief}. " +
  "Period-correct setting and buildings, clothing, equipment and vehicles for {year} in {location}. " +
  "Central action rendered candidly with natural expressions, accurate shadows, era-appropriate lighting, consistent perspective and realistic textures.";

export const GENERATOR_NEGATIVE_TEMPLATE =
  "readable text, signage, logos, flags, insignia, watermark, signature, modern objects, " +
  "anachronistic clothing, vehicles, architecture or technology, plastic skin, oversaturated colors, " +
  "cartoon, painting, illustration, collage, multiple scenes, frame, border";

const NUMBER_WORDS = new Set([
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
  "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety", "hundred", "thousand", "million",
  "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
  "single", "double", "twin", "triple", "pair", "couple", "dozen", "century", "decade",
]);

const LETTERING_WORDS = new Set([
  "text", "lettering", "letters", "writing", "written", "sign", "signs", "signage", "logo", "logos",
  "poster", "posters", "banner", "banners", "label", "labels", "plaque", "plaques", "flag", "flags",
  "insignia", "newspaper", "newspapers", "book", "books", "billboard", "billboards", "typography", "headline", "headlines",
]);

/** Signed integer year -> prompt text: negative years render as a signed year plus a before-year-1 explanation. */
export function formatPromptYear(year: number | null | undefined): string {
  if (year === null || year === undefined || !Number.isFinite(year)) {
    return "an unknown year";
  }
  const y = Math.trunc(year);
  return y < 0 ? `${y} (${-y} years before year 1)` : String(y);
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(title|year|location|visual_brief)\}/g, (m, key: string) => {
    const v = values[key];
    return v !== undefined && v.length > 0 ? v : m;
  });
}

export function normalizeVisualBrief(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

/**
 * Mechanical visual-brief contract. The brief is intentionally positive-only,
 * lowercase generic wording: proper nouns, numerals, number words, quoted
 * strings, negations and lettering-bearing objects are rejected because the
 * image prompt itself must not invite rendered lettering or ungrounded facts.
 */
export function validateVisualBrief(value: string | null | undefined): string[] {
  const brief = normalizeVisualBrief(value);
  if (!brief) return ["visual_brief_empty"];
  const reasons: string[] = [];
  if (/[\p{Lu}]/u.test(brief)) reasons.push("visual_brief_uppercase_or_proper_noun");
  if (/\d/.test(brief)) reasons.push("visual_brief_contains_digit");
  if (/["“”‘’`]/.test(brief)) reasons.push("visual_brief_contains_quoted_string");
  if (/\b(?:no|none|not|never|without|avoid|avoiding|free|absence|absent)\b/i.test(brief)) {
    reasons.push("visual_brief_contains_negation");
  }
  const tokens = brief
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((token) => token.length > 0);
  if (tokens.some((token) => NUMBER_WORDS.has(token))) reasons.push("visual_brief_contains_number_word");
  const lettering = tokens.filter((token) => LETTERING_WORDS.has(token));
  if (lettering.length > 0) reasons.push(`visual_brief_contains_lettering_word:${[...new Set(lettering)].join(",")}`);
  return reasons;
}

/**
 * Builds the positive prompt from the shared template. Missing title /
 * year / location / visual brief leave the {placeholder} literally in place
 * so the admin sees exactly what will be sent (the textarea stays editable).
 */
export function buildGeneratorPrompt(input: {
  title?: string | null;
  year?: number | null;
  location?: string | null;
  visualBrief?: string | null;
}): string {
  return fill(GENERATOR_POSITIVE_TEMPLATE, {
    title: input.title?.trim() ?? "",
    year: formatPromptYear(input.year),
    location: input.location?.trim() ?? "",
    visual_brief: normalizeVisualBrief(input.visualBrief),
  });
}

/** Negative prompt is template-fixed for every generation (no placeholders). */
export function buildGeneratorNegativePrompt(): string {
  return GENERATOR_NEGATIVE_TEMPLATE;
}
