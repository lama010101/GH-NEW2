import { describe, expect, it } from "vitest";
import {
  buildCertifiedDescription,
  buildCertifiedHints,
  buildCertifiedImagePrompts,
  certifiedCountryFromReverseGeocode,
  certifiedMixClassForP31,
  evaluateCertifiedMixCap,
  evaluateSingleYearRule,
  findDuplicateEvent,
  findEvidencePassage,
  htmlToText,
  sourceUrlAllowed,
  validateCertifiedHints,
} from "./certifiedEvent";
import type { WdEntity } from "./wikidataMatch";

const anchors = [
  { qid: "Q1", name: "Battle of Hastings", year: 1066, lat: 50.9, lon: 0.6, placeName: "Hastings", country: "United Kingdom" },
  { qid: "Q2", name: "Battle of Agincourt", year: 1415, lat: 50.4, lon: 2.1, placeName: "Agincourt", country: "France" },
  { qid: "Q3", name: "Battle of Waterloo", year: 1815, lat: 50.7, lon: 4.4, placeName: "Waterloo", country: "Belgium" },
  { qid: "Q4", name: "Yom Kippur War", year: 1973, lat: 31.0, lon: 34.8, placeName: "Sinai", country: "Egypt" },
];

describe("certifiedEvent fixed rules", () => {
  it("finds name, year and place inside one passage of at most 400 characters", () => {
    const text = "Noise. The Battle of Tours, fought on October 11, 732, ended near Poitiers, France after a long campaign. More noise.";
    const found = findEvidencePassage(text, { title: "Battle of Tours", year: 732, placeNames: ["Tours", "Poitiers"] });
    expect(found).not.toBeNull();
    expect(found!.chars).toBeLessThanOrEqual(400);
    expect(found!.passage).toContain("Battle of Tours");
    expect(found!.passage).toContain("732");
  });

  it("rejects facts split across distant passages", () => {
    const text = `Battle of Tours.${"x".repeat(500)} in 732.${"x".repeat(500)} near Poitiers.`;
    expect(findEvidencePassage(text, { title: "Battle of Tours", year: 732, placeNames: ["Poitiers"] })).toBeNull();
  });

  it("requires the correct negative-era marker", () => {
    expect(findEvidencePassage(`The battle happened in 53 ${"B"}${"C"} at Carrhae.`, { title: "battle", year: -53, placeNames: ["Carrhae"] })).not.toBeNull();
    expect(findEvidencePassage("The battle happened in 53 AD at Carrhae.", { title: "battle", year: -53, placeNames: ["Carrhae"] })).toBeNull();
  });

  it("strips HTML before passage scanning", () => {
    const html = `<html><script>bad()</script><body><p>Battle of Hastings was fought in 1066 near Hastings.</p></body></html>`;
    expect(htmlToText(html)).not.toContain("bad()");
    expect(findEvidencePassage(htmlToText(html), { title: "Battle of Hastings", year: 1066, placeNames: ["Hastings"] })).not.toBeNull();
  });

  it("admits only committed non-wiki HTTPS domains", () => {
    expect(sourceUrlAllowed("https://www.ebsco.com/research-starters/x/", ["ebsco.com"])).toBe(true);
    expect(sourceUrlAllowed("https://en.wikipedia.org/wiki/x", ["wikipedia.org"])).toBe(false);
    expect(sourceUrlAllowed("http://www.ebsco.com/x", ["ebsco.com"])).toBe(false);
    expect(sourceUrlAllowed("https://evil.example/x", ["ebsco.com"])).toBe(false);
  });

  it("rejects end dates outside the start year", () => {
    const entity: WdEntity = {
      claims: {
        P580: [{ mainsnak: { datavalue: { value: { time: "+1942-08-23T00:00:00Z", precision: 11 } } } }],
        P582: [{ mainsnak: { datavalue: { value: { time: "+1943-02-02T00:00:00Z", precision: 11 } } } }],
      } as never,
    };
    expect(evaluateSingleYearRule(entity).ok).toBe(false);
  });

  it("rejects pre-1923 calendar boundary dates", () => {
    const entity: WdEntity = {
      claims: {
        P585: [{ mainsnak: { datavalue: { value: { time: "+1066-12-25T00:00:00Z", precision: 11 } } } }],
      } as never,
    };
    expect(evaluateSingleYearRule(entity).reason).toBe("r2_calendar_ambiguous_date");
  });

  it("builds template description exactly", () => {
    expect(buildCertifiedDescription({ title: "Battle of Hastings", placeName: "Hastings", country: "United Kingdom", year: 1066 })).toBe("Battle of Hastings. Hastings, United Kingdom, 1066.");
  });

  it("builds ten non-revealing template hints and rejects an answer-year seed", () => {
    const hints = buildCertifiedHints({ year: 1415, lat: 50.4, lon: 2.1, continent: "Europe", anchors, placeNames: ["Agincourt"] });
    expect(hints).not.toBeNull();
    expect(validateCertifiedHints(hints!, { year: 1415, placeNames: ["Agincourt"] }).ok).toBe(true);
    const bad = hints!.map((h) => h.tier === 5 && h.type === "when" ? { ...h, content: "The year is 1415" } : h);
    expect(validateCertifiedHints(bad, { year: 1415, placeNames: ["Agincourt"] }).ok).toBe(false);
  });

  it("builds digit-free image prompts", () => {
    const prompts = buildCertifiedImagePrompts({ title: "Battle of Hastings", year: 1066, placeName: "Hastings", country: "United Kingdom", evidencePassage: "The Battle of Hastings was fought in 1066 near Hastings." });
    expect(prompts).not.toBeNull();
    expect(prompts!.aiPrompt).not.toMatch(/\d/);
    expect(prompts!.negativePrompt).not.toMatch(/\d/);
  });

  it.each([
    ["Fourth Geneva Convention", "Vatican City", "Switzerland"],
    ["Treaty of Rapallo", "Russian Socialist Federative Soviet Republic", "Italy"],
    ["Battle of Talas", "Kazakhstan", "Kyrgyzstan"],
  ])("uses the reverse-geocoded country for %s instead of the first P17 country", (_title, p17Country, reverseCountry) => {
    expect(certifiedCountryFromReverseGeocode({ reverseCountry, wikidataCountries: [p17Country] })).toBe(reverseCountry);
  });

  it("drops a row when reverse geocoding supplies no country", () => {
    expect(certifiedCountryFromReverseGeocode({ reverseCountry: null, wikidataCountries: ["France"] })).toBeNull();
  });

  it.each([
    {
      name: "Tangshan earthquake",
      candidate: { title: "1976 Tangshan earthquake", year: 1976, lat: 39.664, lon: 118.401 },
      existing: { id: "tangshan-id", title: "The Devastating Tangshan Earthquake", year: 1976, lat: 39.6306, lon: 118.1802 },
    },
    {
      name: "Marco Polo Bridge incident",
      candidate: { title: "Marco Polo Bridge incident", year: 1937, lat: 39.849167, lon: 116.213056 },
      existing: { id: "marco-id", title: "Marco Polo Bridge Incident Sparks Tensions", year: 1937, lat: 39.759, lon: 116.242 },
    },
    {
      name: "Treaty of Rapallo",
      candidate: { title: "Treaty of Rapallo", year: 1922, lat: 44.336111, lon: 9.219444 },
      existing: { id: "rapallo-id", title: "The Signing of the Treaty of Rapallo", year: 1922, lat: 44.35, lon: 9.23 },
    },
  ])("rejects the duplicate $name", ({ candidate, existing }) => {
    const match = findDuplicateEvent(candidate, [existing]);
    expect(match).not.toBeNull();
    expect(match!.event.id).toBe(existing.id);
  });

  it("accepts a same-year non-duplicate that only shares a generic event word", () => {
    const match = findDuplicateEvent(
      { title: "Battle of Hastings", year: 1066, lat: 50.907, lon: 0.595 },
      [{ id: "stamford-id", title: "Battle of Stamford Bridge", year: 1066, lat: 53.9925, lon: -0.9125 }]
    );
    expect(match).toBeNull();
  });

  it("classifies the mix by Wikidata class and enforces both caps", () => {
    expect(certifiedMixClassForP31(["Q178561"])).toBe("conflict");
    expect(certifiedMixClassForP31(["Q188055"])).toBe("conflict");
    expect(certifiedMixClassForP31(["Q198"])).toBe("conflict");
    expect(certifiedMixClassForP31(["Q131569"])).toBe("diplomatic");
    expect(certifiedMixClassForP31(["Q625994"])).toBe("diplomatic");
    expect(certifiedMixClassForP31(["Q321839"])).toBe("diplomatic");
    expect(certifiedMixClassForP31(["Q7944"])).toBe("other");
    const rows = [
      ...Array.from({ length: 15 }, () => "conflict" as const),
      ...Array.from({ length: 10 }, () => "diplomatic" as const),
    ];
    expect(evaluateCertifiedMixCap([...rows, "conflict"]).reason).toBe("mix_cap_conflict_16_above_15");
    expect(evaluateCertifiedMixCap([...rows, "diplomatic"]).reason).toBe("mix_cap_diplomatic_11_above_10");
    expect(evaluateCertifiedMixCap([...rows, "other"]).ok).toBe(true);
  });
});
