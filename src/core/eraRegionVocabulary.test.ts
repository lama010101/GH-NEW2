import { describe, expect, it } from "vitest";
import {
  CONTINENT_IDS,
  continentIdForDisplayName,
  eraForYear,
  eraRangeFor,
  ERAS,
  REGION_CHIP_GROUPS,
} from "./eraRegionVocabulary";

describe("eraForYear", () => {
  it.each([
    [499, "ancient"],
    [500, "medieval"],
    [1499, "medieval"],
    [1500, "earlymodern"],
    [1799, "earlymodern"],
    [1800, "industrial"],
    [1899, "industrial"],
    [1900, "earlytwentieth"],
    [1949, "earlytwentieth"],
    [1950, "postwar"],
    [1989, "postwar"],
    [1990, "contemporary"],
  ] as const)("year %i is %s", (year, era) => {
    expect(eraForYear(year)).toBe(era);
  });

  it.each([
    [-3000, "ancient"],
    [-1, "ancient"],
    [0, "ancient"],
    [-1e9, "ancient"],
    [1e9, "contemporary"],
  ] as const)("signed/extreme year %i is %s", (year, era) => {
    expect(eraForYear(year)).toBe(era);
  });

  it("accepts non-integer finite years", () => {
    expect(eraForYear(1899.9)).toBe("industrial");
    expect(eraForYear(1949.5)).toBe("earlytwentieth");
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "throws RangeError for non-finite year %s",
    (year) => {
      expect(() => eraForYear(year)).toThrow(RangeError);
    },
  );
});

describe("ERAS", () => {
  it("is contiguous with no gap and no overlap", () => {
    expect(ERAS).toHaveLength(7);
    expect(ERAS[0]?.yearMin).toBeNull();
    expect(ERAS[ERAS.length - 1]?.yearMax).toBeNull();
    for (let i = 1; i < ERAS.length; i += 1) {
      expect(ERAS[i]?.yearMin).toBe(ERAS[i - 1]?.yearMax);
    }
    for (const era of ERAS) {
      if (era.yearMin !== null && era.yearMax !== null) {
        expect(era.yearMin).toBeLessThan(era.yearMax);
      }
    }
  });
});

describe("eraRangeFor", () => {
  it("round-trips every era id", () => {
    for (const era of ERAS) {
      expect(eraRangeFor(era.id)).toEqual({
        yearMin: era.yearMin,
        yearMax: era.yearMax,
      });
    }
  });

  it("returns the range containing representative years", () => {
    for (const year of [-3000, 499, 500, 1499, 1500, 1799, 1800, 1899, 1900, 1949, 1950, 1989, 1990, 1e9]) {
      const era = eraForYear(year);
      const range = eraRangeFor(era);
      if (range.yearMin !== null) expect(year).toBeGreaterThanOrEqual(range.yearMin);
      if (range.yearMax !== null) expect(year).toBeLessThan(range.yearMax);
    }
  });
});

describe("continentIdForDisplayName", () => {
  it.each([
    ["Africa", "africa"],
    ["Antarctica", "antarctica"],
    ["Asia", "asia"],
    ["Europe", "europe"],
    ["North America", "north_america"],
    ["Oceania", "oceania"],
    ["South America", "south_america"],
  ] as const)("maps real display string %s", (displayName, id) => {
    expect(continentIdForDisplayName(displayName)).toBe(id);
  });

  it("trims whitespace and matches case-insensitively", () => {
    expect(continentIdForDisplayName("  north america\t")).toBe("north_america");
    expect(continentIdForDisplayName("oCeAnIa")).toBe("oceania");
  });

  it("returns null for unknown names", () => {
    expect(continentIdForDisplayName("Mars")).toBeNull();
    expect(continentIdForDisplayName("unknown_region")).toBeNull();
    expect(continentIdForDisplayName("   ")).toBeNull();
  });
});

describe("REGION_CHIP_GROUPS", () => {
  it("covers all 7 continent ids exactly once", () => {
    const grouped = REGION_CHIP_GROUPS.flatMap((group) => [...group.continents]);
    expect(grouped).toHaveLength(CONTINENT_IDS.length);
    expect(new Set(grouped).size).toBe(CONTINENT_IDS.length);
    expect([...grouped].sort()).toEqual([...CONTINENT_IDS].sort());
  });

  it("groups oceania and antarctica into the oceania_antarctica chip", () => {
    expect(
      REGION_CHIP_GROUPS.find((group) => group.id === "oceania_antarctica")?.continents,
    ).toEqual(["oceania", "antarctica"]);
  });
});
