import {
  OPENROUTER_MAX_TOKENS,
  callOpenRouter,
  catalogFreeCandidate,
  providerPrefix,
  type OpenRouterCatalogModel,
} from "./openrouter";

export const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";

export type ModelProbeRole = "reader" | "judge";

export type ModelPreflightEvidence = {
  role: ModelProbeRole;
  model: string;
  family: string;
  ok: boolean;
  status: number;
  error_class: string | null;
  supports_json: boolean;
  calls: number;
};

export type PickedVerifyModels = {
  a: OpenRouterCatalogModel;
  b: OpenRouterCatalogModel;
  c: OpenRouterCatalogModel | null;
  evidence: ModelPreflightEvidence[];
  candidate_count: number;
};

export function preflightCallCount(evidence: readonly ModelPreflightEvidence[]): number {
  return evidence.reduce((sum, row) => sum + Math.max(0, row.calls), 0);
}

export function supportsResponseJson(model: OpenRouterCatalogModel): boolean {
  return Array.isArray(model.supported_parameters) && model.supported_parameters.includes("response_format");
}

function supportsStructuredOutputs(model: OpenRouterCatalogModel): boolean {
  return Array.isArray(model.supported_parameters) && model.supported_parameters.includes("structured_outputs");
}

function extractJsonObject(text: string): unknown | null {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "").trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function objectCitations(value: unknown): Array<{ source_id: string; quote: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const row = entry as Record<string, unknown>;
    return typeof row.source_id === "string" && typeof row.quote === "string" && row.quote.trim() !== ""
      ? [{ source_id: row.source_id, quote: row.quote }]
      : [];
  });
}

function preflightObject(text: string): Record<string, unknown> | null {
  const parsed = extractJsonObject(text);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
}

function correctedYear(value: unknown): number | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const year = (value as Record<string, unknown>).year;
  return typeof year === "number" && Number.isInteger(year) ? year : null;
}

export function readerPreflightJsonPasses(text: string): boolean {
  const row = preflightObject(text);
  if (!row) return false;
  if (row.verdict !== "WRONG_YEAR" || row.title_ok !== true || row.year_ok !== false || row.place_ok !== true) return false;
  if (correctedYear(row.corrected) !== 1890) return false;
  const citations = objectCitations(row.evidence);
  const s1 = citations.some((entry) => entry.source_id === "S1");
  const s2 = citations.some((entry) => entry.source_id === "S2");
  const yearEvidence = citations.some((entry) => entry.quote.includes("1890"));
  return s1 && s2 && yearEvidence;
}

export function judgePreflightJsonPasses(text: string): boolean {
  const row = preflightObject(text);
  if (!row) return false;
  return (
    row.verdict === "WRONG_YEAR" &&
    row.title_ok === true &&
    row.year_ok === false &&
    row.place_ok === true &&
    typeof row.reason === "string" &&
    row.reason.trim() !== ""
  );
}

export function preflightJsonPasses(text: string): boolean {
  return readerPreflightJsonPasses(text);
}

export function freeCatalogCandidates(rows: unknown): OpenRouterCatalogModel[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row): row is OpenRouterCatalogModel => row !== null && typeof row === "object" && typeof (row as { id?: unknown }).id === "string")
    .filter(catalogFreeCandidate)
    .sort((a, b) => {
      const structured = Number(supportsStructuredOutputs(b)) - Number(supportsStructuredOutputs(a));
      if (structured !== 0) return structured;
      const json = Number(supportsResponseJson(b)) - Number(supportsResponseJson(a));
      if (json !== 0) return json;
      return Number(b.context_length ?? 0) - Number(a.context_length ?? 0) || a.id.localeCompare(b.id);
    });
}

export async function fetchModelCatalog(apiKey: string, fetchImpl: typeof fetch = fetch): Promise<OpenRouterCatalogModel[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetchImpl(OPENROUTER_MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}`, "X-Title": "GH-verify" },
      signal: controller.signal,
    });
    if (!response.ok) return [];
    const body = await response.json().catch(() => null);
    return freeCatalogCandidates(body && typeof body === "object" ? (body as { data?: unknown }).data : []);
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type PickVerifyModelsInput = {
  apiKey: string;
  fetchImpl?: typeof fetch;
  maxPreflights?: number;
  preflightAttempts?: number;
  preflightRetryDelayMs?: number;
  preflightConcurrency?: number;
  excludedFamilies?: readonly string[];
};

const READER_PREFLIGHT_INSTRUCTIONS =
  "Judge whether the claim title, signed integer year, and place are correct. verdict must be one of TRUE,FALSE,WRONG_YEAR,WRONG_PLACE,MISNAMED,NOT_REAL,GENERIC,UNVERIFIABLE,AMBIGUOUS. Cite exact quotes of at most 25 words copied from pack source text. evidence must be an array of objects, never strings, each exactly like {\"source_id\":\"S1\",\"quote\":\"exact copied words\"}. When relevant evidence is available, cite quotes from at least two different family values and include evidence for the correct year and place. Before finalizing, check that your evidence actually uses at least two different family values when the pack contains relevant sources from at least two families; do not ignore non-wikimedia sources. corrected must be null or an object containing only corrected year,title,place. Output keys: verdict,title_ok,year_ok,place_ok,evidence,corrected.";

function preflightClaim() {
  return {
    ref: "preflight:alderney-observatory",
    title: "Alderney Observatory Inauguration",
    year: 1891,
    place: "Alderney, Channel Islands",
    description: "The Alderney Observatory inauguration is claimed to have occurred in 1891 at Alderney.",
  };
}

function readerPreflightEvidenceText(source: "S1" | "S2"): string {
  const padding =
    "The station notebook describes instruments, weather observations, donor subscriptions, building maintenance, and unrelated shipping traffic in detail. ";
  if (source === "S1") {
    return `${padding.repeat(8)}The Alderney Observatory was formally inaugurated on 14 May 1890 at Alderney, Channel Islands. A storm damaged the observatory shutters in 1891, and repairs were completed later that year. ${padding.repeat(5)}`;
  }
  return `${padding.repeat(7)}The new Alderney observatory opened in May 1890 on Alderney, the gazette recorded. A supplementary catalogue printed in 1891 listed the already-opened station among working observatories. ${padding.repeat(5)}`;
}

function preflightMessages(role: ModelProbeRole): { role: "system" | "user"; content: string }[] {
  const claim = preflightClaim();
  if (role === "reader") {
    return [
      { role: "system", content: "You are reader A in a strict fact verifier. Use only the supplied evidence pack, never outside knowledge. Return exactly one JSON object." },
      {
        role: "user",
        content: JSON.stringify({
          instructions: READER_PREFLIGHT_INSTRUCTIONS,
          claim,
          evidence_pack: [
            { id: "S1", family: "chronicle", url: "https://example.test/chronicle", text: readerPreflightEvidenceText("S1") },
            { id: "S2", family: "gazette", url: "https://example.test/gazette", text: readerPreflightEvidenceText("S2") },
          ],
        }),
      },
    ];
  }
  return [
    { role: "system", content: "You are independent judge B in a strict fact verifier. You see only mechanically proven quote evidence. Return exactly one JSON object; use verdict INSUFFICIENT when the evidence cannot decide." },
    {
      role: "user",
      content: JSON.stringify({
        instructions:
          "Judge the claim using only this evidence. verdict must be TRUE,FALSE,WRONG_YEAR,WRONG_PLACE,MISNAMED,NOT_REAL,GENERIC,UNVERIFIABLE,AMBIGUOUS,INSUFFICIENT. corrected must be null or an object containing only corrected year,title,place. Output keys: verdict,title_ok,year_ok,place_ok,reason,corrected.",
        claim,
        proven_evidence: [
          {
            source_id: "S1",
            family: "chronicle",
            quote: "The Alderney Observatory was formally inaugurated on 14 May 1890",
            surrounding_text: "The Alderney Observatory was formally inaugurated on 14 May 1890 at Alderney, Channel Islands.",
            mechanical_proof: { found: true, year: false, place: true },
          },
          {
            source_id: "S2",
            family: "gazette",
            quote: "The new Alderney observatory opened in May 1890 on Alderney",
            surrounding_text: "The new Alderney observatory opened in May 1890 on Alderney, the gazette recorded.",
            mechanical_proof: { found: true, year: false, place: true },
          },
        ],
      }),
    },
  ];
}

type ProbeOutcome = {
  role: ModelProbeRole;
  jsonOk: boolean;
  result: Awaited<ReturnType<typeof callOpenRouter>>;
  attemptsMade: number;
};

async function probeModel(
  model: OpenRouterCatalogModel,
  input: PickVerifyModelsInput,
  role: ModelProbeRole,
): Promise<ProbeOutcome> {
  const preflightAttempts = Math.max(1, input.preflightAttempts ?? 3);
  const messages = preflightMessages(role);
  const validator = role === "reader" ? readerPreflightJsonPasses : judgePreflightJsonPasses;
  let result: Awaited<ReturnType<typeof callOpenRouter>> | null = null;
  let attemptsMade = 0;
  for (let attempt = 0; attempt < preflightAttempts; attempt += 1) {
    if (attempt > 0) await sleep(Math.max(1, input.preflightRetryDelayMs ?? 1200));
    attemptsMade += 1;
    result = await callOpenRouter({
      apiKey: input.apiKey,
      catalogModel: model,
      messages,
      maxTokens: (OPENROUTER_MAX_TOKENS),
      json: supportsResponseJson(model),
      fetchImpl: input.fetchImpl,
    });
    if (result.error_class !== "rate_limited") break;
  }
  if (!result) throw new Error("preflight_not_attempted");
  return { role, jsonOk: result.ok && validator(result.text), result, attemptsMade };
}

type ModelProbeRecord = {
  model: OpenRouterCatalogModel;
  family: string;
  readerOk: boolean;
  judgeOk: boolean;
};

async function preflightModelRoles(
  model: OpenRouterCatalogModel,
  input: PickVerifyModelsInput,
): Promise<{ record: ModelProbeRecord; probes: ProbeOutcome[] }> {
  const family = providerPrefix(model.id);
  const reader = await probeModel(model, input, "reader");
  const probes = [reader];
  let judgeOk = reader.jsonOk;
  // A model that cannot finish the long reader task can still be a useful
  // judge because the judge sees only short, mechanically proven quotes. Probe
  // that separate capability only for well-formed HTTP responses; transport
  // failures and rate limits describe availability, not judge capability.
  if (!reader.jsonOk && reader.result.status === 200) {
    const judge = await probeModel(model, input, "judge");
    probes.push(judge);
    judgeOk = judge.jsonOk;
  }
  return {
    record: { model, family, readerOk: reader.jsonOk, judgeOk },
    probes,
  };
}

function chooseRoles(records: readonly ModelProbeRecord[]): { a: ModelProbeRecord; b: ModelProbeRecord; c: ModelProbeRecord | null } | null {
  const a = records.find((row) => row.readerOk);
  if (!a) return null;
  const b = records.find((row) => row.family !== a.family && row.judgeOk);
  if (!b) return null;
  const c = records.find((row) => row.family !== a.family && row.family !== b.family && row.judgeOk) ?? null;
  return { a, b, c };
}

export async function pickVerifyModels(input: PickVerifyModelsInput): Promise<PickedVerifyModels | null> {
  const catalog = await fetchModelCatalog(input.apiKey, input.fetchImpl);
  const evidence: ModelPreflightEvidence[] = [];
  const records: ModelProbeRecord[] = [];
  const probedFamilies = new Set<string>();
  const excludedFamilies = new Set((input.excludedFamilies ?? []).map((family) => family.replace(/^~+/u, "")));
  const maxPreflights = Math.max(1, input.maxPreflights ?? 12);
  const concurrency = Math.max(1, Math.min(6, input.preflightConcurrency ?? 2));
  let preflights = 0;
  let index = 0;
  let selection = chooseRoles(records);

  while (!selection && preflights < maxPreflights && index < catalog.length) {
    const chunk: OpenRouterCatalogModel[] = [];
    const chunkFamilies = new Set<string>();
    while (chunk.length < concurrency && preflights + chunk.length < maxPreflights && index < catalog.length) {
      const model = catalog[index];
      index += 1;
      const family = providerPrefix(model.id);
      if (probedFamilies.has(family) || chunkFamilies.has(family) || excludedFamilies.has(family)) continue;
      chunk.push(model);
      chunkFamilies.add(family);
    }
    if (chunk.length === 0) break;

    const rows = await Promise.all(chunk.map((model) => preflightModelRoles(model, input)));
    preflights += chunk.length;
    for (const row of rows) {
      probedFamilies.add(row.record.family);
      records.push(row.record);
      for (const probe of row.probes) {
        evidence.push({
          role: probe.role,
          model: row.record.model.id,
          family: row.record.family,
          ok: probe.jsonOk,
          status: probe.result.status,
          error_class: probe.result.error_class ?? (probe.jsonOk ? null : "bad_json"),
          supports_json: supportsResponseJson(row.record.model),
          calls: probe.attemptsMade,
        });
      }
    }
    selection = chooseRoles(records);
  }

  if (!selection) return null;
  return {
    a: selection.a.model,
    b: selection.b.model,
    c: selection.c?.model ?? null,
    evidence,
    candidate_count: catalog.length,
  };
}
