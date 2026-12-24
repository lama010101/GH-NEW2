import { describe, expect, it } from "vitest";
import { catalogFreeCandidate, providerPrefix } from "./openrouter";
import {
  freeCatalogCandidates,
  judgePreflightJsonPasses,
  pickVerifyModels,
  preflightJsonPasses,
  readerPreflightJsonPasses,
} from "./modelPicker";
import { resetOpenRouterRateLimiter } from "./openrouter";

function model(over: Record<string, unknown> = {}) {
  return {
    id: "acme/test:free",
    context_length: 32_000,
    pricing: { prompt: "0", completion: "0" },
    supported_parameters: ["response_format"],
    architecture: { input_modalities: ["text"], output_modalities: ["text"] },
    ...over,
  };
}

const validReader = JSON.stringify({
  verdict: "WRONG_YEAR",
  title_ok: true,
  year_ok: false,
  place_ok: true,
  evidence: [
    { source_id: "S1", quote: "The Alderney Observatory was formally inaugurated on 14 May 1890" },
    { source_id: "S2", quote: "The new Alderney observatory opened in May 1890 on Alderney" },
  ],
  corrected: { year: 1890 },
});

const validJudge = JSON.stringify({
  verdict: "WRONG_YEAR",
  title_ok: true,
  year_ok: false,
  place_ok: true,
  reason: "Both proven quotes date the inauguration to 1890, not the claimed 1891.",
  corrected: { year: 1890 },
});

describe("catalogFreeCandidate", () => {
  it("accepts text-capable multimodal input when output is text-only", () => {
    expect(catalogFreeCandidate(model({ architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] } }))).toBe(true);
  });

  it("rejects non-text input, non-text output, paid prices, and short context", () => {
    expect(catalogFreeCandidate(model({ architecture: { input_modalities: ["image"], output_modalities: ["text"] } }))).toBe(false);
    expect(catalogFreeCandidate(model({ architecture: { input_modalities: ["text"], output_modalities: ["text", "image"] } }))).toBe(false);
    expect(catalogFreeCandidate(model({ pricing: { prompt: "0.0001", completion: "0" } }))).toBe(false);
    expect(catalogFreeCandidate(model({ context_length: 31_999 }))).toBe(false);
  });
});

describe("providerPrefix", () => {
  it("normalizes hidden-alias leading tildes into the same provider family", () => {
    expect(providerPrefix("~z-ai/glm-latest:free")).toBe("z-ai");
    expect(providerPrefix("z-ai/glm-5.3:free")).toBe("z-ai");
    expect(providerPrefix("~recursive/flint-latest:free")).toBe("recursive");
  });
});

describe("freeCatalogCandidates ordering", () => {
  it("prefers structured-output candidates before plain response-format candidates", () => {
    const rows = freeCatalogCandidates([
      model({ id: "plain/a:free", supported_parameters: ["response_format"], context_length: 1_000_000 }),
      model({ id: "structured/b:free", supported_parameters: ["response_format", "structured_outputs"], context_length: 32_000 }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(["structured/b:free", "plain/a:free"]);
  });

  it("uses context length as a tie-break among equally structured candidates", () => {
    const rows = freeCatalogCandidates([
      model({ id: "small/a:free", supported_parameters: ["response_format", "structured_outputs"], context_length: 32_000 }),
      model({ id: "large/b:free", supported_parameters: ["response_format", "structured_outputs"], context_length: 1_000_000 }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(["large/b:free", "small/a:free"]);
  });
});

describe("role-specific preflight validators", () => {
  it("accepts exact or markdown-wrapped reader JSON with object citations from both preflight families", () => {
    expect(readerPreflightJsonPasses(validReader)).toBe(true);
    expect(preflightJsonPasses(`\`\`\`json\n${validReader}\n\`\`\``)).toBe(true);
  });

  it("rejects reader output with the wrong verdict, string citations, or a single evidence family", () => {
    expect(readerPreflightJsonPasses("")).toBe(false);
    expect(readerPreflightJsonPasses("not json")).toBe(false);
    expect(readerPreflightJsonPasses(JSON.stringify({ ...JSON.parse(validReader), verdict: "TRUE", year_ok: true }))).toBe(false);
    expect(readerPreflightJsonPasses(JSON.stringify({ ...JSON.parse(validReader), evidence: ["S1: opened in 1890"] }))).toBe(false);
    expect(readerPreflightJsonPasses(JSON.stringify({ ...JSON.parse(validReader), evidence: [JSON.parse(validReader).evidence[0]] }))).toBe(false);
  });

  it("accepts a judge response that independently detects the wrong year", () => {
    expect(judgePreflightJsonPasses(validJudge)).toBe(true);
    expect(judgePreflightJsonPasses(JSON.stringify({ ...JSON.parse(validJudge), verdict: "INSUFFICIENT" }))).toBe(false);
  });
});

describe("pickVerifyModels role-aware selection", () => {
  it("assigns a reader-capable model to A while retaining a judge-only model for B", async () => {
    resetOpenRouterRateLimiter();
    const rows = [
      model({ id: "judgeonly/capable:free", supported_parameters: ["response_format", "structured_outputs"], context_length: 1_000_000 }),
      model({ id: "reader/capable:free", supported_parameters: ["response_format", "structured_outputs"], context_length: 500_000 }),
      model({ id: "third/capable:free", supported_parameters: ["response_format", "structured_outputs"], context_length: 300_000 }),
    ];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const textUrl = String(url);
      if (textUrl.includes("/models")) return new Response(JSON.stringify({ data: rows }), { status: 200, headers: { "content-type": "application/json" } });
      const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string; messages?: Array<{ content?: string }> };
      const system = body.messages?.[0]?.content ?? "";
      if (system.includes("reader A")) {
        const content = body.model === "reader/capable:free" ? validReader : "{}";
        return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: validJudge } }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const picked = await pickVerifyModels({ apiKey: "test", fetchImpl, maxPreflights: 3, preflightAttempts: 1, preflightConcurrency: 3 } as never);
    expect(picked?.a.id).toBe("reader/capable:free");
    expect(picked?.b.id).toBe("judgeonly/capable:free");
    expect(picked?.c?.id).toBe("third/capable:free");
    expect(picked?.evidence.some((row) => row.role === "judge" && row.model === "judgeonly/capable:free" && row.ok)).toBe(true);
  });

  it("stops preflighting later catalog entries once independent A and B roles are filled", async () => {
    resetOpenRouterRateLimiter();
    const rows = [
      model({ id: "reader/capable:free", supported_parameters: ["response_format", "structured_outputs"], context_length: 1_000_000 }),
      model({ id: "judgeonly/capable:free", supported_parameters: ["response_format", "structured_outputs"], context_length: 900_000 }),
      model({ id: "unneeded/capable:free", supported_parameters: ["response_format", "structured_outputs"], context_length: 800_000 }),
    ];
    const chatted: string[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const textUrl = String(url);
      if (textUrl.includes("/models")) return new Response(JSON.stringify({ data: rows }), { status: 200, headers: { "content-type": "application/json" } });
      const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string; messages?: Array<{ content?: string }> };
      chatted.push(String(body.model));
      const system = body.messages?.[0]?.content ?? "";
      if (system.includes("reader A")) {
        const content = body.model === "reader/capable:free" ? validReader : "{}";
        return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: validJudge } }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const picked = await pickVerifyModels({ apiKey: "test", fetchImpl, maxPreflights: 3, preflightAttempts: 1, preflightConcurrency: 2 } as never);
    expect(picked?.a.id).toBe("reader/capable:free");
    expect(picked?.b.id).toBe("judgeonly/capable:free");
    expect(chatted).not.toContain("unneeded/capable:free");
  });

  it("preflights a bounded candidate chunk concurrently instead of serializing independent providers", async () => {
    resetOpenRouterRateLimiter();
    const rows = ["one", "two", "three", "four"].map((family) => model({ id: `${family}/capable:free`, supported_parameters: ["response_format", "structured_outputs"], context_length: 100_000 }));
    let chatCalls = 0;
    let activeCalls = 0;
    let maxActiveCalls = 0;
    const fetchImpl = (async (url: string | URL | Request) => {
      const textUrl = String(url);
      if (textUrl.includes("/models")) return new Response(JSON.stringify({ data: rows }), { status: 200, headers: { "content-type": "application/json" } });
      chatCalls += 1;
      activeCalls += 1;
      maxActiveCalls = Math.max(maxActiveCalls, activeCalls);
      await new Promise((resolve) => setTimeout(resolve, 150));
      activeCalls -= 1;
      return new Response(JSON.stringify({ choices: [{ message: { content: validReader } }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const picked = await pickVerifyModels({ apiKey: "test", fetchImpl, maxPreflights: 4, preflightAttempts: 1, preflightConcurrency: 4 } as never);
    expect(picked).not.toBeNull();
    expect(chatCalls).toBeGreaterThanOrEqual(3);
    expect(maxActiveCalls).toBeGreaterThanOrEqual(3);
  });


  it("skips excluded families when selecting fallback models", async () => {
    resetOpenRouterRateLimiter();
    const rows = [
      model({ id: "alpha/capable:free", supported_parameters: ["response_format", "structured_outputs"], context_length: 1_000_000 }),
      model({ id: "beta/capable:free", supported_parameters: ["response_format", "structured_outputs"], context_length: 900_000 }),
      model({ id: "gamma/capable:free", supported_parameters: ["response_format", "structured_outputs"], context_length: 800_000 }),
    ];
    const chatted: string[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const textUrl = String(url);
      if (textUrl.includes("/models")) return new Response(JSON.stringify({ data: rows }), { status: 200, headers: { "content-type": "application/json" } });
      const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      chatted.push(String(body.model));
      return new Response(JSON.stringify({ choices: [{ message: { content: validReader } }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const picked = await pickVerifyModels({ apiKey: "test", fetchImpl, maxPreflights: 3, preflightAttempts: 1, preflightConcurrency: 2, excludedFamilies: ["alpha"] } as never);
    expect(picked?.a.id).toBe("beta/capable:free");
    expect(picked?.b.id).toBe("gamma/capable:free");
    expect(chatted).not.toContain("alpha/capable:free");
  });

  it("retries a transient 429 preflight instead of discarding an otherwise capable family", async () => {
    resetOpenRouterRateLimiter();
    const first = model({ id: "alpha/capable:free", supported_parameters: ["response_format", "structured_outputs"], context_length: 100_000 });
    const second = model({ id: "beta/capable:free", supported_parameters: ["response_format", "structured_outputs"], context_length: 90_000 });
    let alphaCalls = 0;
    let chatCalls = 0;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const textUrl = String(url);
      if (textUrl.includes("/models")) return new Response(JSON.stringify({ data: [first, second] }), { status: 200, headers: { "content-type": "application/json" } });
      chatCalls += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      if (body.model === "alpha/capable:free") {
        alphaCalls += 1;
        if (alphaCalls === 1) return new Response(JSON.stringify({ error: { message: "rate limited", code: 429 } }), { status: 429, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: validReader } }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const picked = await pickVerifyModels({ apiKey: "test", fetchImpl, maxPreflights: 2, preflightAttempts: 2, preflightRetryDelayMs: 1, preflightConcurrency: 2 } as never);
    expect(picked?.a.id).toBe("alpha/capable:free");
    expect(picked?.b.id).toBe("beta/capable:free");
    expect(picked?.c).toBeNull();
    expect(picked?.evidence.filter((row) => row.model === "alpha/capable:free").reduce((sum, row) => sum + row.calls, 0)).toBe(2);
    expect(chatCalls).toBe(3);
  });
});
