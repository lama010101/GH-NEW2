import { describe, expect, it } from "vitest";
import { buildChatBody, callOpenRouter, OPENROUTER_MAX_TOKENS, OPENROUTER_REASONING_MAX_TOKENS } from "./openrouter";

describe("buildChatBody token budget", () => {
  it("allows the verifier-sized 4000-token budget needed by free reasoning models", () => {
    const body = buildChatBody({
      model: "test/free:free",
      messages: [{ role: "user", content: "return json" }],
      maxTokens: 4000,
      json: true,
    });
    expect(OPENROUTER_MAX_TOKENS).toBe(4000);
    expect(body.max_tokens).toBe(4000);
  });

  it("caps hidden reasoning so free reasoning models leave output budget", () => {
    const body = buildChatBody({
      model: "test/free:free",
      messages: [{ role: "user", content: "return json" }],
      maxTokens: 4000,
      json: true,
    });
    expect(OPENROUTER_REASONING_MAX_TOKENS).toBe(1000);
    expect(body.reasoning).toEqual({ exclude: true, max_tokens: 1000 });
    expect(body.reasoning).not.toHaveProperty("effort");
  });
});

describe("callOpenRouter response-body timeout", () => {
  it("classifies a response body that never completes as a timeout instead of hanging", async () => {
    const stream = new ReadableStream({ start() {} });
    const fetchImpl = (async () => new Response(stream, { status: 200 })) as typeof fetch;
    const started = Date.now();
    const result = await callOpenRouter({
      apiKey: "test",
      catalogModel: {
        id: "test/free:free",
        context_length: 32_000,
        pricing: { prompt: "0", completion: "0" },
        architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      },
      messages: [{ role: "user", content: "return json" }],
      maxTokens: 100,
      fetchImpl,
      bodyTimeoutMs: 20,
    });
    expect(result.error_class).toBe("timeout");
    expect(result.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
