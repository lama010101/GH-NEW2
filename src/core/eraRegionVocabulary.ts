// LRN-BUILD-UNATTENDEDBATCH-1213-977-B
// Canonical era and region vocabulary. Pure and isomorphic: no I/O and no
// runtime imports. Years are signed numbers in half-open ranges
// [yearMin, yearMax); null means unbounded.

export const ERAS = [
  { id: "ancient", yearMin: null, yearMax: 500 },
  { id: "medieval", yearMin: 500, yearMax: 1500 },
  { id: "earlymodern", yearMin: 1500, yearMax: 1800 },
  { id: "industrial", yearMin: 1800, yearMax: 1900 },
  { id: "earlytwentieth", yearMin: 1900, yearMax: 1950 },
  { id: "postwar", yearMin: 1950, yearMax: 1990 },
  { id: "contemporary", yearMin: 1990, yearMax: null },
] as const;

export type EraId = (typeof ERAS)[number]["id"];

/**
 * Returns the canonical era for any finite signed year, including negative
 * and non-integer years. Non-finite input is outside the signed-year domain
 * and throws RangeError.
 */
export function eraForYear(signedYear: number): EraId {
  if (!Number.isFinite(signedYear)) {
    throw new RangeError("eraForYear requires a finite signed year");
  }
  const era = ERAS.find(
    (candidate) =>
      (candidate.yearMin === null || signedYear >= candidate.yearMin) &&
      (candidate.yearMax === null || signedYear < candidate.yearMax),
  );
  if (!era) throw new RangeError("no canonical era contains the finite signed year");
  return era.id;
}

export function eraRangeFor(id: EraId): { yearMin: number | null; yearMax: number | null } {
  const era = ERAS.find((candidate) => candidate.id === id);
  if (!era) throw new RangeError("unknown canonical era id");
  return { yearMin: era.yearMin, yearMax: era.yearMax };
}

export const CONTINENT_IDS = [
  "africa",
  "antarctica",
  "asia",
  "europe",
  "north_america",
  "oceania",
  "south_america",
] as const;

export type ContinentId = (typeof CONTINENT_IDS)[number];

const CONTINENT_ID_BY_DISPLAY_NAME: Readonly<Record<string, ContinentId>> = {
  africa: "africa",
  antarctica: "antarctica",
  asia: "asia",
  europe: "europe",
  "north america": "north_america",
  oceania: "oceania",
  "south america": "south_america",
};

export function continentIdForDisplayName(name: string): ContinentId | null {
  return CONTINENT_ID_BY_DISPLAY_NAME[name.trim().toLowerCase()] ?? null;
}

export const REGION_CHIP_GROUPS: readonly {
  id: string;
  continents: readonly ContinentId[];
}[] = [
  { id: "europe", continents: ["europe"] },
  { id: "asia", continents: ["asia"] },
  { id: "north_america", continents: ["north_america"] },
  { id: "south_america", continents: ["south_america"] },
  { id: "africa", continents: ["africa"] },
  { id: "oceania_antarctica", continents: ["oceania", "antarctica"] },
];
