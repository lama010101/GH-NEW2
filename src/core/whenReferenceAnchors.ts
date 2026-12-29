// GEN-FIX-WHENCLUES-1229-001 — When tiers 2/4: a DIFFERENT dated event, distance computed in code.
// Pure module: no I/O, no env, no clock, no randomness.

import type { CandidateHint } from "./narrationGrounding";

export const CODE_ANCHOR_SOURCE = "code_anchor";

const RAW = `-2560 Great Pyramid of Giza completed; -776 First recorded Olympic Games; -490 Battle of Marathon; -323 Death of Alexander the Great; -221 Qin unifies China; -44 Assassination of Julius Caesar; 79 Eruption of Vesuvius; 180 Death of Marcus Aurelius; 276 Accession of Emperor Probus; 284 Diocletian becomes Roman emperor; 325 Council of Nicaea; 410 Visigoths sack Rome; 455 Vandals sack Rome; 476 Fall of the Western Roman Empire; 532 Nika riots; 570 Traditional birth year of Muhammad; 622 The Hijra; 636 Battle of the Yarmuk; 645 Taika Reforms; 687 Battle of Tertry; 732 Battle of Tours; 762 Founding of Baghdad; 800 Charlemagne crowned emperor; 814 Death of Charlemagne; 843 Treaty of Verdun; 871 Alfred the Great becomes king; 911 Treaty of Saint-Clair-sur-Epte; 962 Otto I crowned emperor; 987 Hugh Capet becomes king; 1000 Leif Erikson reaches North America; 1054 East-West Schism; 1066 Battle of Hastings; 1099 Crusaders take Jerusalem; 1152 Frederick Barbarossa becomes German king; 1158 Founding of Munich; 1189 Richard the Lionheart crowned; 1215 Sealing of Magna Carta; 1258 Mongols sack Baghdad; 1271 Marco Polo sets out; 1291 Fall of Acre; 1325 Founding of Tenochtitlan; 1348 Black Death reaches England; 1368 Ming dynasty founded; 1415 Battle of Agincourt; 1431 Execution of Joan of Arc; 1455 Wars of the Roses begin; 1469 Marriage of Ferdinand and Isabella; 1494 Treaty of Tordesillas; 1498 Vasco da Gama reaches India; 1517 Luther's Ninety-five Theses; 1533 Elizabeth I is born; 1543 Copernicus publishes On the Revolutions; 1557 Portuguese settle in Macau; 1571 Battle of Lepanto; 1588 Spanish Armada defeated; 1603 Death of Elizabeth I; 1607 Founding of Jamestown; 1620 Mayflower voyage; 1636 Founding of Harvard College; 1648 Peace of Westphalia; 1666 Great Fire of London; 1675 King Philip's War begins; 1689 English Bill of Rights; 1703 Founding of Saint Petersburg; 1715 Death of Louis XIV; 1727 Death of Isaac Newton; 1741 Death of Vivaldi; 1755 Lisbon earthquake; 1763 End of the Seven Years' War; 1769 Birth of Napoleon; 1776 US Declaration of Independence; 1789 Storming of the Bastille; 1804 Napoleon crowns himself emperor; 1815 Battle of Waterloo; 1823 Monroe Doctrine; 1833 British Slavery Abolition Act; 1840 Treaty of Waitangi; 1848 Revolutions across Europe; 1857 Indian Rebellion; 1865 Lincoln assassinated; 1871 German Empire proclaimed; 1883 Eruption of Krakatoa; 1889 Eiffel Tower completed; 1896 First modern Olympic Games; 1903 Wright brothers' first flight; 1908 Tunguska explosion; 1914 Panama Canal opens; 1919 Treaty of Versailles; 1922 Tutankhamun's tomb found; 1927 Lindbergh crosses the Atlantic; 1929 Wall Street Crash; 1933 Roosevelt takes office; 1937 Hindenburg disaster; 1941 Attack on Pearl Harbor; 1945 United Nations founded; 1949 NATO founded; 1953 First ascent of Everest; 1957 Sputnik 1 launched; 1961 Berlin Wall built; 1965 First spacewalk; 1969 First crewed Moon landing; 1973 Yom Kippur War; 1976 Founding of Apple; 1979 Iranian Revolution; 1982 Falklands War; 1986 Chernobyl disaster; 1989 Fall of the Berlin Wall; 1991 Dissolution of the Soviet Union; 1994 Channel Tunnel opens; 1997 Hong Kong returns to China; 2001 September 11 attacks; 2004 Indian Ocean tsunami; 2007 First iPhone goes on sale; 2011 Fukushima nuclear accident; 2015 Paris climate agreement; 2019 Notre-Dame fire; 2020 COVID-19 declared a pandemic; 2022 Death of Elizabeth II; 2024 Paris Olympics`;

export type ReferenceAnchor = { year: number; name: string };

export const REFERENCE_ANCHORS: readonly ReferenceAnchor[] = RAW.split(";").map((row) => {
  const [year, ...name] = row.trim().split(" ");
  return { year: Number(year), name: name.join(" ") };
});

// Words too common to show that an anchor is about the same subject as the candidate.
const COMMON = new Set([
  "about", "across", "attack", "attacks", "battle", "becomes", "begin", "begins", "birth", "built", "college",
  "completed", "council", "crowned", "crowns", "death", "declaration", "declared", "defeated", "disaster",
  "emperor", "empire", "first", "found", "founded", "founding", "great", "modern", "office", "opens", "publishes",
  "reaches", "recorded", "returns", "revolution", "settle", "takes", "traditional", "treaty", "world",
]);

function words(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length >= 4 && !COMMON.has(w));
}

/** Stable FNV-1a hash, used only to vary the choice between candidates. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

export function pickWhenReferenceAnchors(input: {
  year: number;
  title?: string | null;
  description?: string | null;
  seed?: string | null;
}): CandidateHint[] {
  const subject = new Set(words(`${input.title ?? ""} ${input.description ?? ""}`));
  const seed = input.seed ?? input.title ?? String(input.year);
  const usable = REFERENCE_ANCHORS.filter((a) => !words(a.name).some((w) => subject.has(w)));
  const out: CandidateHint[] = [];
  const taken = new Set<string>();
  // Tier 4 picks first: where anchors are sparse, the single close one must go to the close clue.
  for (const [tier, min, max] of [[4, 1, 5], [2, 10, 30]] as const) {
    const pool = usable
      .filter((a) => !taken.has(a.name))
      .map((a) => ({ ...a, distance: Math.abs(input.year - a.year) }))
      .filter((a) => a.distance >= 1 && a.distance <= 40);
    let choices = pool.filter((a) => a.distance >= min && a.distance <= max);
    if (choices.length === 0 && pool.length > 0) {
      const nearest = Math.min(...pool.map((a) => a.distance));
      choices = pool.filter((a) => a.distance === nearest);
    }
    if (choices.length === 0) continue;
    const pick = choices[hash(`${seed}:${tier}`) % choices.length]!;
    taken.add(pick.name);
    out.push({ tier, type: "when", content: pick.name, metadata: { years: pick.distance, source: CODE_ANCHOR_SOURCE } });
  }
  return out.sort((a, b) => a.tier - b.tier);
}

export function isCodeAnchor(hint: CandidateHint): boolean {
  return hint.metadata?.source === CODE_ANCHOR_SOURCE;
}
