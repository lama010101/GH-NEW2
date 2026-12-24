import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
  wikipediaFullExtractApiUrl,
  archiveInsideQueries,
  archiveTokenAndQueries,
  archiveMetadataQueries,
  mergeArchiveDocs,
  archiveEvidenceText,
  rankArchiveSearchDocs,
  selectArchiveInsideSnippets,
  bestWindow,
  composeEvidenceWindows,
  mapWithConcurrency,
  openAlexSearchQueries,
  archiveAdvancedSearchUrl,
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


const usmex: VerifyClaim = {
  ref: "test:usmex",
  title: "United States Declares War on Mexico!",
  year: 1846,
  place: "Washington, D.C., United States",
  lat: null,
  lon: null,
  description: "On May 13, 1846, the United States Congress overwhelmingly approved a declaration of war against Mexico, marking the official start of the Mexican-American War.",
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

  it("can request a full article extract for one selected page without the intro cap", () => {
    const url = wikipediaFullExtractApiUrl("en", "123");
    expect(url).toContain("explaintext=1");
    expect(url).toContain("pageids=123");
    expect(url).not.toContain("exintro=1");
  });
});


describe("archiveAdvancedSearchUrl", () => {
  it("requests enough metadata rows for credibility ranking instead of trusting the first few search hits", () => {
    const url = archiveAdvancedSearchUrl('"Mexican-American War" AND mediatype:texts');
    expect(url).toContain("rows=20");
    expect(url).toContain("fl%5B%5D=identifier");
    expect(url).toContain("output=json");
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


describe("openAlexSearchQueries", () => {
  it("uses distinctive entity phrases with the claim year before broad title fallbacks", () => {
    const oscar: VerifyClaim = {
      ref: "test:oscar",
      title: "Clint Eastwood Wins Best Director Oscar",
      year: 1992,
      place: "Los Angeles, California, United States",
      lat: null,
      lon: null,
      description: "In 1992, Clint Eastwood won the Academy Award for Best Director for his work on the Western film Unforgiven.",
    };
    const queries = openAlexSearchQueries(oscar);
    expect(queries).toContain("Clint Eastwood 1992");
    expect(queries.indexOf("Clint Eastwood 1992")).toBeLessThan(queries.indexOf(`${oscar.title} 1992`));
  });

  it("extracts person entities after the first description sentence for retrieval queries", () => {
    const thai: VerifyClaim = {
      ref: "test:thai",
      title: "1957 Thai General Election and Military Coup",
      year: 1957,
      place: "Bangkok, Thailand, Thailand",
      lat: null,
      lon: null,
      description: "In 1957, Thailand experienced intense political turbulence marked by the general election in February. The year culminated in a dramatic military coup led by Field Marshal Sarit Thanarat in September, overthrowing the government of then-Prime Minister Plaek Phibunsongkhram.",
    };
    expect(archiveSearchPhrases(thai).some((phrase) => phrase.includes("Sarit Thanarat"))).toBe(true);
    expect(openAlexSearchQueries(thai).some((query) => query.includes("Sarit Thanarat") && query.includes("1957"))).toBe(true);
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


  it("prefers dated scholarly histories over undated user fiction with a similar title", () => {
    const ranked = rankArchiveSearchDocs([
      { identifier: "fanfic", title: "The Mexican American War", description: "A young man time travels to the Mexican American War and must survive." },
      { identifier: "scholarly", title: "A short, offhand, killing affair : soldiers and social conflict during the Mexican-American War", date: "2002-01-01T00:00:00Z", description: "Includes bibliographical references and index" },
    ], usmex);
    expect(ranked[0]?.identifier).toBe("scholarly");
  });

  it("does not emit bibliographic metadata alone as archive evidence", () => {
    const source = readFileSync(resolve(__dirname, "retrieval.ts"), "utf8");
    expect(source).not.toContain("text = archiveEvidenceText(title, description);");
  });

  it("examines a wider ranked candidate set so accessible full-text books can outrank controlled metadata-only items", () => {
    const source = readFileSync(resolve(__dirname, "retrieval.ts"), "utf8");
    expect(source).toContain("rankArchiveSearchDocs(docs, claim, 8)");
  });


  it("does not use unfiltered whole-book downloads as archive evidence", () => {
    const source = readFileSync(resolve(__dirname, "retrieval.ts"), "utf8");
    expect(source).not.toContain("https://archive.org/download/");
  });


  it("bounds archive candidate expansion to a wall-clock retrieval budget", () => {
    const source = readFileSync(resolve(__dirname, "retrieval.ts"), "utf8");
    expect(source).toContain("ARCHIVE_RETRIEVAL_BUDGET_MS");
    expect(source).toContain("remainingArchiveBudgetMs");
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


  it("scores a long article by its best focused evidence window rather than scattered token accumulation", () => {
    const mexicoClaim = {
      ...credit,
      title: "United States Declares War on Mexico!",
      year: 1846,
      place: "Washington, D.C., United States, United States",
      description: "On May 13, 1846, the United States Congress overwhelmingly approved a declaration of war against Mexico, marking the official start of the Mexican-American War.",
    };
    const pad = (length: number) => "neutral filler ".repeat(Math.ceil(length / "neutral filler ".length)).slice(0, length);
    const scattered =
      "Washington declares overwhelmingly. " + pad(2500) +
      "approved declaration against marking official start. " + pad(2500) +
      "United States Congress Mexico Mexican American war May 1846. " + pad(2500) +
      "Washington United States Mexico war.";
    const strongestCluster = "United States Congress Mexico Mexican American war May 1846.";
    const exactEvidence = "On May 13, 1846, the United States Congress passed an act declaring war against Mexico. The declaration resulted in the Mexican-American War.";
    const yearOverview = "1846 in the United States. Events. Washington. United States. Mexico. War. Congress. " + pad(2000) + "Governors and senators list.";
    // focused-window invariant: distant clusters must not accumulate beyond the best single window
    expect(scoreWikipediaEvidence(scattered, mexicoClaim)).toBeLessThanOrEqual(scoreWikipediaEvidence(strongestCluster, mexicoClaim) + 6);
    // production regression: exact event evidence must clearly outrank year-overview accumulation
    expect(scoreWikipediaEvidence(exactEvidence, mexicoClaim)).toBeGreaterThan(scoreWikipediaEvidence(yearOverview, mexicoClaim) * 2);
  });

describe("bestWindow", () => {

  it("anchors a deep event sentence instead of a token-rich bibliography window", () => {
    const mexicoClaim = {
      ...credit,
      title: "United States Declares War on Mexico!",
      year: 1846,
      place: "Washington, D.C., United States, United States",
      description: "On May 13, 1846, the United States Congress overwhelmingly approved a declaration of war against Mexico, marking the official start of the Mexican-American War.",
    };
    const pad = (length: number) => "neutral filler ".repeat(Math.ceil(length / "neutral filler ".length)).slice(0, length);
    const exactSentence = "The U.S. Congress approved the declaration of war against Mexico on May 13, 1846. The official start of hostilities was between the United States and Mexican American forces.";
    const exactZone = pad(1200) + exactSentence + pad(2300 - exactSentence.length);
    const seeSentence = "Bibliography of the Mexican American War, Washington official records, United States Congress, Mexico, United States, Mexican American war, May 1846.";
    const seeZone = pad(1200) + seeSentence + pad(2300 - seeSentence.length);
    const text = pad(40250) + exactZone + pad(119000 - 40250 - 3500) + seeZone;
    const window = bestWindow(text, mexicoClaim, 3500);
    expect(window).toContain("Congress approved the declaration of war against Mexico");
    expect(window).not.toContain("Bibliography of the Mexican American War");
  });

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

describe("composeEvidenceWindows", () => {
  const thaiClaim: VerifyClaim = {
    ref: "test:thai",
    title: "1957 Thai General Election and Military Coup",
    year: 1957,
    place: "Bangkok, Thailand, Thailand",
    lat: null,
    lon: null,
    description: "In 1957, Thailand held a general election followed by a military coup led by Field Marshal Sarit Thanarat in Bangkok.",
  };

  it("appends a place-bearing excerpt when the primary event window lacks place tokens", () => {
    const pad = (length: number) => "neutral filler ".repeat(Math.ceil(length / 15)).slice(0, length);
    const eventZone = "He was ousted in 1957 by Field Marshal Sarit Thanarat, who seized power in a military coup after the disputed elections of 26 February 1957.";
    const placeZone = "The coup group gathered in Bangkok, the capital of Thailand, where Sarit consolidated control over the government.";
    const text = pad(3000) + eventZone + pad(6000) + placeZone + pad(3000);
    const composed = composeEvidenceWindows(text, thaiClaim, 3500);
    expect(composed).toContain("Sarit Thanarat");
    expect(composed).toContain("Bangkok");
    expect(composed.length).toBeLessThanOrEqual(3600);
  });

  it("does not fabricate place content when the article never mentions the place", () => {
    const pad = (length: number) => "neutral filler ".repeat(Math.ceil(length / 15)).slice(0, length);
    const eventZone = "He was ousted in 1957 by Field Marshal Sarit Thanarat, who seized power in a military coup after the disputed elections of 26 February 1957.";
    const text = pad(3000) + eventZone + pad(9000);
    const composed = composeEvidenceWindows(text, thaiClaim, 3500);
    expect(composed).not.toContain("Bangkok");
    expect(composed).toContain("Sarit Thanarat");
  });

  it("keeps full-width event evidence when the primary window already carries place tokens", () => {
    const pad = (length: number) => "neutral filler ".repeat(Math.ceil(length / 15)).slice(0, length);
    const eventZone = "In Bangkok he was ousted in 1957 by Field Marshal Sarit Thanarat, who seized power in a military coup after the disputed elections of 26 February 1957.";
    const text = pad(3000) + eventZone + pad(9000);
    const composed = composeEvidenceWindows(text, thaiClaim, 3500);
    expect(composed).toContain("Bangkok");
    expect(composed).toContain("Sarit Thanarat");
    expect(composed.length).toBeGreaterThan(2000);
  });
});

describe("archiveTokenAndQueries", () => {
  it("builds boolean AND metadata queries from significant event tokens for exact-phrase misses", () => {
    const kharkiv: VerifyClaim = {
      ref: "t",
      title: "Opening of the First Train Station in Kharkiv",
      year: 1862,
      place: "Kharkiv, Kharkiv Oblast, Ukraine, Ukraine",
      lat: null,
      lon: null,
      description: "The first train station in Kharkiv opened in 1862, marking the city connection to the growing railway network.",
    };
    const queries = archiveTokenAndQueries(kharkiv);
    expect(queries.length).toBeGreaterThan(0);
    expect(queries[0]).toContain("kharkiv");
    expect(queries[0].toLowerCase()).toContain("and");
    expect(queries[0]).toContain("mediatype:texts");
    expect(queries[0]).toMatch(/railway|railroad|station|train/i);
  });

  it("scopes leading token-AND queries to the title field for metadata precision", () => {
    const queries = archiveTokenAndQueries(usmex);
    expect(queries[0]).toMatch(/^title:\(/);
    expect(queries.some((q) => q.startsWith("title:("))).toBe(true);
  });

  it("prefers distinctive event tokens over generic place-only tokens", () => {
    const queries = archiveTokenAndQueries(usmex);
    expect(queries.length).toBeGreaterThan(0);
    const first = queries[0].toLowerCase();
    expect(first).toContain("mexico");
    expect(first).toMatch(/war|declaration|congress/);
    expect(queries[0]).toContain("mediatype:texts");
  });

  it("returns an empty list when the claim has no significant tokens", () => {
    expect(archiveTokenAndQueries({ ...usmex, title: "The of and", description: "" })).toEqual([]);
  });
});

describe("archiveMetadataQueries", () => {
  it("combines exact-phrase, token-AND, and fallback queries in one deduplicated list", () => {
    const queries = archiveMetadataQueries(usmex);
    expect(queries.some((q) => q.startsWith(String.fromCharCode(34)))).toBe(true);
    expect(queries.some((q) => q.toLowerCase().includes(") and mediatype:texts"))).toBe(true);
    expect(new Set(queries).size).toBe(queries.length);
    expect(queries.length).toBeGreaterThanOrEqual(3);
  });
});

describe("mergeArchiveDocs", () => {
  it("dedupes by identifier preserving first-seen order across lists", () => {
    const a = [{ identifier: "x", title: "X" }, { identifier: "y", title: "Y" }];
    const b = [{ identifier: "y", title: "Y2" }, { identifier: "z", title: "Z" }];
    const merged = mergeArchiveDocs([a, b]);
    expect(merged.map((d) => d.identifier)).toEqual(["x", "y", "z"]);
    expect(merged[1].title).toBe("Y");
  });

  it("drops rows without a string identifier", () => {
    const merged = mergeArchiveDocs([[{ title: "no id" }, { identifier: "ok" }]]);
    expect(merged.map((d) => d.identifier)).toEqual(["ok"]);
  });
});
