import { describe, expect, it } from "vitest";
import {
  CLUE_TAGS,
  CLUE_TAGGER_ERROR_RATE_ACCEPT_MAX,
  CLUE_TAGGER_ERROR_RATE_ITERATE_MAX,
  CLUE_TAGGER_MIN_INTER_MODEL_AGREEMENT,
  classifyTaggerErrorRate,
  isClueTag,
  parseTaggerOutput,
} from "./clueTaxonomy";

describe("CLUE_TAGS", () => {
  it("is exactly the nine controlled tag ids", () => {
    expect(CLUE_TAGS).toEqual([
      "vehicles",
      "clothing",
      "architecture",
      "signage_typography",
      "technology_devices",
      "photo_medium",
      "landscape_flora",
      "uniforms_insignia",
      "people_customs",
    ]);
  });

  it("isClueTag accepts every controlled tag and rejects unknown values", () => {
    for (const tag of CLUE_TAGS) expect(isClueTag(tag)).toBe(true);
    expect(isClueTag("animals")).toBe(false);
    expect(isClueTag("")).toBe(false);
    expect(isClueTag(null)).toBe(false);
    expect(isClueTag(5)).toBe(false);
  });
});

describe("parseTaggerOutput", () => {
  it("accepts an object of the exact shape", () => {
    expect(parseTaggerOutput({ tags: ["vehicles", "clothing"] })).toEqual({
      ok: true,
      tags: ["vehicles", "clothing"],
    });
  });

  it("accepts a JSON string of the exact shape", () => {
    expect(parseTaggerOutput('{"tags":["architecture","photo_medium"]}')).toEqual({
      ok: true,
      tags: ["architecture", "photo_medium"],
    });
  });

  it("accepts an empty tag array", () => {
    expect(parseTaggerOutput({ tags: [] })).toEqual({ ok: true, tags: [] });
  });

  it("dedupes repeated tags while preserving first occurrence order", () => {
    expect(
      parseTaggerOutput({ tags: ["vehicles", "clothing", "vehicles", "people_customs", "clothing"] }),
    ).toEqual({ ok: true, tags: ["vehicles", "clothing", "people_customs"] });
  });

  it("rejects non-array tags", () => {
    const result = parseTaggerOutput({ tags: "vehicles" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("array");
  });

  it("rejects unknown tags", () => {
    const result = parseTaggerOutput({ tags: ["vehicles", "animals"] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("unknown");
  });

  it("rejects non-string tag values as unknown tags", () => {
    const result = parseTaggerOutput({ tags: ["vehicles", 7] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("unknown");
  });

  it("rejects extra object keys", () => {
    const result = parseTaggerOutput({ tags: [], confidence: 80 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("extra");
  });

  it("rejects a missing tags key", () => {
    const result = parseTaggerOutput({});
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("tags");
  });

  it.each([null, undefined, 3, true, [], "not json", '["vehicles"]'])(
    "rejects input outside the exact object shape: %s",
    (raw) => {
      expect(parseTaggerOutput(raw).ok).toBe(false);
    },
  );
});

describe("tagger quality constants", () => {
  it("exports the plan thresholds", () => {
    expect(CLUE_TAGGER_ERROR_RATE_ACCEPT_MAX).toBe(0.05);
    expect(CLUE_TAGGER_ERROR_RATE_ITERATE_MAX).toBe(0.1);
    expect(CLUE_TAGGER_MIN_INTER_MODEL_AGREEMENT).toBe(0.7);
  });
});

describe("classifyTaggerErrorRate", () => {
  it("accepts rates up to and including 0.05", () => {
    expect(classifyTaggerErrorRate(0)).toBe("accept");
    expect(classifyTaggerErrorRate(0.05)).toBe("accept");
  });

  it("iterates rates above 0.05 up to and including 0.10", () => {
    expect(classifyTaggerErrorRate(0.0500000001)).toBe("iterate");
    expect(classifyTaggerErrorRate(0.1)).toBe("iterate");
  });

  it("drops rates above 0.10 through 1", () => {
    expect(classifyTaggerErrorRate(0.1000000001)).toBe("drop");
    expect(classifyTaggerErrorRate(1)).toBe("drop");
  });

  it.each([-0.000001, -1, 1.000001, 2, Number.NaN, Number.POSITIVE_INFINITY])(
    "throws RangeError for out-of-range rate %s",
    (rate) => {
      expect(() => classifyTaggerErrorRate(rate)).toThrow(RangeError);
    },
  );
});
