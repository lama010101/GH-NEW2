const RELATIVE_URL_BASE = "https://relative-only.invalid";

/**
 * Returns a same-origin relative path for post-login navigation, or the
 * fallback when the value could be interpreted as an external URL.
 */
export function safeNextPath(
  rawNext: string | null | undefined,
  fallback = "/home"
): string {
  if (!rawNext) return fallback;
  if (!rawNext.startsWith("/")) return fallback;
  if (rawNext.startsWith("//")) return fallback;
  if (rawNext.includes("\\")) return fallback;

  try {
    const parsed = new URL(rawNext, RELATIVE_URL_BASE);
    if (parsed.origin !== RELATIVE_URL_BASE) return fallback;
  } catch {
    return fallback;
  }

  return rawNext;
}
