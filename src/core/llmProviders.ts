// Free, OpenAI-compatible providers used instead of OpenRouter.
export type DirectProviderId = "google" | "groq" | "ollama";

export type DirectProvider = {
  id: DirectProviderId;
  url: string;
  keyEnv: string | null;
  rpm: number;
  supportsVision: boolean;
};

type Env = Record<string, string | undefined>;

export function isDirectProvider(value: string): value is DirectProviderId {
  return value === "google" || value === "groq" || value === "ollama";
}

export function directProvider(id: DirectProviderId, env: Env = process.env): DirectProvider {
  if (id === "google") {
    return { id, url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", keyEnv: "GEMINI_API_KEY", rpm: 8, supportsVision: true };
  }
  if (id === "groq") {
    return { id, url: "https://api.groq.com/openai/v1/chat/completions", keyEnv: "GROQ_API_KEY", rpm: 8, supportsVision: false };
  }
  const base = (env.OLLAMA_BASE_URL || "http://localhost:11434").replace(/\/+$/, "");
  return { id, url: `${base}/v1/chat/completions`, keyEnv: null, rpm: 60, supportsVision: true };
}

/** null = the provider needs a key and none is set. */
export function providerKey(provider: DirectProvider, env: Env = process.env): string | null {
  if (provider.keyEnv === null) return "ollama";
  return env[provider.keyEnv]?.trim() || null;
}

/** "groq:openai/gpt-oss-120b" -> { provider: "groq", model: "openai/gpt-oss-120b" } */
export function parseModelRef(ref: string): { provider: DirectProviderId; model: string } | null {
  const at = ref.indexOf(":");
  if (at <= 0) return null;
  const provider = ref.slice(0, at);
  const model = ref.slice(at + 1);
  return isDirectProvider(provider) && model ? { provider, model } : null;
}

/** Direct providers take images as base64 data, not as remote URLs. */
export async function inlineImages(messages: unknown[], fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<unknown[]> {
  return Promise.all(
    messages.map(async (message) => {
      const content = (message as { content?: unknown }).content;
      if (!Array.isArray(content)) return message;
      const parts = await Promise.all(
        content.map(async (part) => {
          const image = (part as { image_url?: { url?: unknown } }).image_url;
          if (typeof image?.url !== "string" || image.url.startsWith("data:")) return part;
          const response = await fetchImpl(image.url, { signal });
          if (!response.ok) throw new Error(`image_download_${response.status}`);
          const type = response.headers.get("content-type")?.split(";")[0] || "image/jpeg";
          const data = Buffer.from(await response.arrayBuffer()).toString("base64");
          return { ...(part as object), image_url: { ...image, url: `data:${type};base64,${data}` } };
        })
      );
      return { ...(message as object), content: parts };
    })
  );
}
