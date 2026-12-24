import { describe, expect, it } from "vitest";
import {
  archiveSearchPhrases,
  archivePrimaryPhrases,
  buildArchiveOrQuery,
  cleanArchiveSnippet,
  scoreWikipediaTitle,
  scoreWikipediaEvidence,
  wikipediaSearchQueries,
  retrieveEvidence,
  wikipediaExtractsApiUrl,
  archiveInsideQueries,
  archiveEvidenceText,
  rankArchiveSearchDocs,
  selectArchiveInsideSnippets,
  bestWindow,
  mapWithConcurrency,
} from "./retrieval";
import type { VerifyClaim } from "../../../src/core/verifyTypes";

const lazic: VerifyClaim = {
  ref: "test:lazic",
  title: "Byzantine Forces Besiege Petra in the Lazic War",
  year: 544,
  place: "Petra, Lazica (near modern Tsikhisdziri, Adjara, Georgia), Georgia",
  lat: null,
  lon: null,
  description: "In 544, during the Lazic War between the Byzantine Empire and the Sassanian Empire, Byzantine forces under General Dagisthaeus laid siege to the fortress city of Petra in Lazica.",
};

const credit: VerifyClaim = {
  ref: "test:credit",
  title: "The Crédit Mobilier Scandal Unveiled",
  year: 1873,
  place: "Washington D.C., United States",
  lat: null,
  lon: null,
  description: "In 1873, the Crédit Mobilier scandal broke in Washington D.C., revealing corruption associated with the Union Pacific Railroad.",
};

describe("wikipediaSearchQueries", () => {
  it("uses the precise description sentence before broader title-only fallbacks", () => {
    const queries = wikipediaSearchQueries(lazic);
    expect(queries[0]).toContain("544");
    expect(queries.some((query) => query.includes("Dagisthaeus"))).toBe(true);
    expect(queries[queries.length - 1]).toBe(lazic.title);
  });
});

describe("scoreWikipediaTitle", () => {
  it("ranks exact event-name matches above merely related pages", () => {
    expect(scoreWikipediaTitle("Crédit Mobilier scandal", credit)).toBeGreaterThan(scoreWikipediaTitle("Comstock Act of 1873", credit));
    expect(scoreWikipediaTitle("Siege of Petra (550–551)", lazic)).toBeGreaterThan(scoreWikipediaTitle("Justinian I", lazic));
  });
});


describe("scoreWikipediaEvidence", () => {
  it("uses distinctive description entities to prefer the correct same-title event article", () => {
    const correct = "The siege of Petra in 550 was part of the Lazic War. Dagisthaeus led Byzantine forces against the Sasanian garrison in Lazica.";
    const wrong = "In 541 Khosrow captured Petra after a siege during the Roman Persian wars, without any mention of Dagisthaeus.";
    expect(scoreWikipediaEvidence(correct, lazic)).toBeGreaterThan(scoreWikipediaEvidence(wrong, lazic));
  });

  it("does not use the claimed year as a relevance requirement", () => {
    const withoutClaimedYear = "Dagisthaeus led Byzantine forces against Petra in Lazica during the Lazic War.";
    expect(scoreWikipediaEvidence(withoutClaimedYear, lazic)).toBeGreaterThan(0);
  });
});


describe("wikipediaExtractsApiUrl", () => {
  it("requests intro extracts for every batched candidate page", () => {
    const url = wikipediaExtractsApiUrl("en", ["1", "2", "3"]);
    expect(url).toContain("exintro=1");
    expect(url).toContain("exlimit=3");
    expect(url).toContain("pageids=1%7C2%7C3");
  });
});

describe("archiveSearchPhrases", () => {
  it("extracts distinctive event phrases from titles and descriptions", () => {
    expect(archiveSearchPhrases(lazic)).toContain("Lazic War");
    expect(archiveSearchPhrases(lazic)).toContain("General Dagisthaeus");
    expect(archiveSearchPhrases(credit)).toContain("Crédit Mobilier");
  });

  it("builds a single quoted OR query without duplicate or empty phrases", () => {
    const query = buildArchiveOrQuery(["Lazic War", "Lazic War", "General Dagisthaeus"]);
    expect(query).toBe('("Lazic War" OR "General Dagisthaeus") AND mediatype:texts');
  });
});


describe("archivePrimaryPhrases", () => {
  it("prefers precise event phrases over broad contextual empires or places", () => {
    expect(archivePrimaryPhrases(lazic)[0]).toBe("Lazic War");
    expect(archivePrimaryPhrases(credit)[0]).toBe("Crédit Mobilier");
  });

  it("falls back to the exact battle title when no description entities exist", () => {
    const hastings: VerifyClaim = { ref: "test:hastings", title: "Battle of Hastings", year: 1066, place: "Hastings, England", lat: null, lon: null, description: null };
    expect(archivePrimaryPhrases(hastings)[0]).toBe("Battle of Hastings");
  });
});

describe("cleanArchiveSnippet", () => {
  it("removes archive highlight markup and compacts OCR whitespace", () => {
    expect(cleanArchiveSnippet("THE   <IA_FTS_MATCH>LAZIC   WAR</IA_FTS_MATCH>   (549-556  A.D.)")).toBe("THE LAZIC WAR (549-556 A.D.)");
  });
});

describe("retrieveEvidence adapter scheduling", () => {
  it("runs independent adapters concurrently while preserving adapter order", async () => {
    const claim: VerifyClaim = { ref: "test:parallel", title: "Battle of Hastings", year: 1066, place: "Hastings, England", lat: null, lon: null, description: null };
    const makeAdapter = (name: string) => ({
      name,
      async search() {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return [{ url: `https://${name}.example/item`, title: name, text: `${name} evidence` }];
      },
    });
    const started = Date.now();
    const bundle = await retrieveEvidence(claim, [makeAdapter("one"), makeAdapter("two")]);
    const elapsed = Date.now() - started;
    expect(bundle.adapters.map((row) => row.adapter)).toEqual(["one", "two"]);
    expect(bundle.sources).toHaveLength(2);
    expect(elapsed).toBeLessThan(130);
  });
});

describe("mapWithConcurrency", () => {
  it("bounds concurrency while preserving input order", async () => {
    let active = 0;
    let maxActive = 0;
    const rows = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async (value) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return value * 10;
    });
    expect(rows).toEqual([10, 20, 30, 40, 50]);
    expect(maxActive).toBe(2);
  });
});

describe("selectArchiveInsideSnippets", () => {
  it("prefers substantive prose passages over table-of-contents snippets", () => {
    const toc = "Gobazes seeks protection of Justinian — Dagisthaeus besieges Petra — Revolt of the Abasgians — Apsilia — Bessas besieges and takes Petra — Persian siege of Archaeopolis — Peace of 562 A.D. 441-468";
    const prose = "Meanwhile Dagisthaeus was accused of misconducting the siege of Petra, through disloyalty or culpable negligence. Justinian ordered that he should be arrested, and appointed Bessas in his stead.";
    const rows = selectArchiveInsideSnippets([toc, prose], lazic, 2);
    expect(rows[0]).toBe(prose);
  });

  it("deduplicates snippets and rejects empty or irrelevant matches", () => {
    const relevant = "Meanwhile Dagisthaeus was accused of misconducting the siege of Petra in Lazica.";
    const rows = selectArchiveInsideSnippets([relevant, relevant, "the brown fox jumps repeatedly", ""], lazic, 4);
    expect(rows).toEqual([relevant]);
  });
});

describe("archiveInsideQueries", () => {
  it("tries rare entity tokens before broader event phrases and includes accent-folded variants", () => {
    const lazicQueries = archiveInsideQueries(lazic);
    expect(lazicQueries).toContain("Dagisthaeus");
    expect(lazicQueries.indexOf("Dagisthaeus")).toBeLessThan(lazicQueries.indexOf("Lazic War"));
    const creditQueries = archiveInsideQueries(credit);
    expect(creditQueries).toContain("Mobilier");
    expect(creditQueries).toContain("Credit Mobilier");
  });
});

describe("rankArchiveSearchDocs", () => {
  it("prefers a title tightly about the event over a merely related generic collection", () => {
    const ranked = rankArchiveSearchDocs([
      { identifier: "generic", title: "Congress investigates : a documented history, 1792-1974" },
      { identifier: "dedicated", title: "The Credit Mobilier of America; its origin and history" },
    ], credit);
    expect(ranked[0]?.identifier).toBe("dedicated");
  });

  it("deduplicates copies of the same work while preserving distinct editions", () => {
    const ranked = rankArchiveSearchDocs([
      { identifier: "copy1", title: "The Credit Mobilier of America" },
      { identifier: "copy2", title: "The Credit Mobilier of America" },
      { identifier: "other", title: "On the Recent History of the Credit Mobilier" },
    ], credit);
    expect(ranked.map((row) => row.identifier)).toEqual(["copy1", "other"]);
  });
});

describe("bestWindow", () => {
  it("chooses the window with event-specific evidence rather than the first bare year occurrence", () => {
    const prefix = `1873 publication catalogue filler. ${"unrelated text ".repeat(180)}`;
    const evidence = "The Credit Mobilier scandal broke in 1873 in Washington, revealing corruption in the Union Pacific Railroad.";
    const suffix = ` ${"trailing unrelated text ".repeat(180)}`;
    const window = bestWindow(prefix + evidence + suffix, credit, 1200);
    expect(window).toContain("Credit Mobilier scandal broke in 1873");
    expect(window).not.toBe(prefix.slice(0, 1200));
  });
});

describe("archivePrimaryPhrases place filtering", () => {
  it("drops place-only context phrases unless they are part of the event title", () => {
    expect(archivePrimaryPhrases(credit)).not.toContain("Washington D.C");
    expect(archivePrimaryPhrases(credit)[0]).toBe("Crédit Mobilier");
  });
});

describe("archiveEvidenceText", () => {
  it("does not present bibliographic scan metadata as event-date evidence", () => {
    const text = archiveEvidenceText("Behind the scenes in Washington", "A graphic account of the investigation", ["The investigation occurred in Washington."]);
    expect(text).toContain("Behind the scenes in Washington");
    expect(text).toContain("Matched passages:");
    expect(text).not.toContain("Archive metadata date");
  });
});
