import { describe, expect, it, vi } from "vitest";
import { pickVerifyModels } from "../../scripts/verify/lib/modelPicker";
import { parseModelRef, providerKey, directProvider, inlineImages } from "./llmProviders";

describe("direct free providers", () => {
  it("parses refs and keeps slashes in the model id", () => {
    expect(parseModelRef("groq:openai/gpt-oss-120b")).toEqual({ provider: "groq", model: "openai/gpt-oss-120b" });
    expect(parseModelRef("google/gemma-4-31b-it:free")).toBeNull();
  });

  it("reports a missing key", () => {
    expect(providerKey(directProvider("google", {}), {})).toBeNull();
  });

  it("never calls OpenRouter when picking verifier models", async () => {
    vi.stubEnv("GEMINI_API_KEY", "g-test");
    vi.stubEnv("GROQ_API_KEY", "q-test");
    const urls: string[] = [];
    const fetchImpl = (async (url: unknown) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
    }) as typeof fetch;
    const picked = await pickVerifyModels({ apiKey: "", fetchImpl });
    expect(picked?.a.id).toBe("google:gemini-3.8-flash");
    expect(urls).toHaveLength(3);
    expect(urls.some((url) => url.includes("openrouter"))).toBe(false);
    vi.unstubAllEnvs();
  });

  it("sends image bytes instead of a remote URL", async () => {
    const fetchImpl = (async () => new Response("abc", { headers: { "content-type": "image/png" } })) as typeof fetch;
    const [message] = await inlineImages([{ role: "user", content: [{ type: "image_url", image_url: { url: "https://x/y.png" } }] }], fetchImpl);
    expect((message as { content: { image_url: { url: string } }[] }).content[0].image_url.url).toBe("data:image/png;base64,YWJj");
  });
});
