import { createAuthenticatedServerClient } from "@/core/supabaseServer";
import { getVerifiedAuthIdentity } from "@/core/verifiedAuth";

/**
 * Throws if the current request's access token cannot be verified or the
 * verified user's profiles.role is not 'admin'. Returns the verified identity
 * for callers that need user info. Used by admin server actions as a
 * defense-in-depth check independent of middleware.
 */
export async function requireAdmin() {
  const supabase = createAuthenticatedServerClient();
  const identity = await getVerifiedAuthIdentity(supabase.auth);

  if (!identity) {
    throw new Error("Unauthorized");
  }

  const { data, error } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", identity.id)
    .maybeSingle();

  if (error || !data || data.role !== "admin") {
    throw new Error("Forbidden");
  }

  return { user: identity };
}
