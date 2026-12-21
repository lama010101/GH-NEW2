// LRN-BUILD-UNATTENDEDBATCH-1213-977-C
// Controlled clue-tag taxonomy and strict tagger-output parser. Pure and
// isomorphic: no I/O and no runtime imports.

export const CLUE_TAGS = [
  "vehicles",
  "clothing",
  "architecture",
  "signage_typography",
  "technology_devices",
  "photo_medium",
  "landscape_flora",
  "uniforms_insignia",
  "people_customs",
] as const;

export type ClueTag = (typeof CLUE_TAGS)[number];

const CLUE_TAG_SET: ReadonlySet<string> = new Set(CLUE_TAGS);

export function isClueTag(value: unknown): value is ClueTag {
  return typeof value === "string" && CLUE_TAG_SET.has(value);
}

export type TaggerOutputParseResult =
  | { ok: true; tags: ClueTag[] }
  | { ok: false; reason: string };

function reject(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

/**
 * Parses strict tagger output: either a JSON string or an object of the exact
 * shape { "tags": [...] }. Unknown tags, non-array tags, missing keys, extra
 * keys, and malformed JSON are rejected with a short machine-usable reason.
 * An empty tags array is valid; duplicate tags are removed preserving first
 * occurrence order.
 */
export function parseTaggerOutput(raw: unknown): TaggerOutputParseResult {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return reject("invalid JSON string");
    }
  }

  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return reject("input must be an object");
  }

  const keys = Object.keys(value);
  if (keys.some((key) => key !== "tags")) {
    return reject("extra keys are not allowed");
  }
  if (!Object.prototype.hasOwnProperty.call(value, "tags")) {
    return reject("missing tags key");
  }

  const tags = (value as { tags: unknown }).tags;
  if (!Array.isArray(tags)) {
    return reject("tags must be an array");
  }

  for (const tag of tags) {
    if (!isClueTag(tag)) return reject("unknown tag");
  }

  return { ok: true, tags: Array.from(new Set(tags)) };
}

export const CLUE_TAGGER_ERROR_RATE_ACCEPT_MAX = 0.05;
export const CLUE_TAGGER_ERROR_RATE_ITERATE_MAX = 0.1;
export const CLUE_TAGGER_MIN_INTER_MODEL_AGREEMENT = 0.7;

/**
 * Classifies a finite error-rate fraction in [0, 1]. Values outside that
 * domain, including NaN and infinities, throw RangeError.
 */
export function classifyTaggerErrorRate(rate: number): "accept" | "iterate" | "drop" {
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new RangeError("tagger error rate must be a finite number in [0, 1]");
  }
  if (rate <= CLUE_TAGGER_ERROR_RATE_ACCEPT_MAX) return "accept";
  if (rate <= CLUE_TAGGER_ERROR_RATE_ITERATE_MAX) return "iterate";
  return "drop";
}
