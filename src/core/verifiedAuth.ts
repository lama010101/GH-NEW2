export type VerifiedAuthIdentity = {
  id: string;
  email: string | null;
};

type GetClaimsResponse = {
  data: unknown;
  error: unknown;
};

type AuthWithClaims = {
  getClaims: () => Promise<GetClaimsResponse>;
};

const VERIFIED_AUTH_TIMEOUT_MS = 5000;

function readClaims(data: unknown): Record<string, unknown> | null {
  if (typeof data !== "object" || data === null || !("claims" in data)) {
    return null;
  }
  const claims = (data as { claims?: unknown }).claims;
  if (typeof claims !== "object" || claims === null) {
    return null;
  }
  return claims as Record<string, unknown>;
}

/**
 * Verifies the access token with Supabase Auth and returns only the trusted
 * identity claims. Returns null on missing claims, auth errors, or timeout.
 */
export async function getVerifiedAuthIdentity(
  auth: AuthWithClaims,
  timeoutMs = VERIFIED_AUTH_TIMEOUT_MS
): Promise<VerifiedAuthIdentity | null> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<null>((resolve) => {
    timeout = setTimeout(() => resolve(null), timeoutMs);
  });

  try {
    const result = await Promise.race<GetClaimsResponse | null>([
      auth.getClaims().catch(() => null),
      timeoutPromise,
    ]);

    if (!result || result.error) return null;
    const claims = readClaims(result.data);
    if (!claims) return null;

    const sub = claims.sub;
    if (typeof sub !== "string" || sub.length === 0) return null;

    return {
      id: sub,
      email: typeof claims.email === "string" ? claims.email : null,
    };
  } catch {
    return null;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
