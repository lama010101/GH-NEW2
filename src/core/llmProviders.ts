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
