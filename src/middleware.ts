import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { verifyPartyKitSecret } from "@/server/partykitAuth";
import { authCookieDomainForHost } from "@/core/authCookie";
import { safeNextPath } from "@/core/safeNext";
import { getVerifiedAuthIdentity } from "@/core/verifiedAuth";

/**
 * Routes that do NOT require authentication.
 * Everything else redirects to /login if no Supabase session is present.
 */
// /sw.js is a self-unregistering kill-switch service worker served as a static
// file from public/. It must be reachable without auth so stale SWs from prior
// deployments can update/unregister instead of receiving a /login HTML redirect.
// BRAND-BUILD-PURPLEICONS-1015-003: manifest must be fetchable pre-login (installs from the public landing page).
// /sitemap.xml, /robots.txt and /events(+/*) are the SEO surface: they must be
// reachable by anonymous crawlers or the sitemap can never be indexed.
// "/events" is an exact match; the "/events/" prefix below covers slugs.
const PUBLIC_PATHS = ["/", "/login", "/auth/callback", "/help", "/privacy", "/terms", "/sw.js", "/grow", "/manifest.json",
  "/sitemap.xml", "/robots.txt", "/events", "/how-we-work"];

// Public API routes that must remain reachable without authentication.
// All other /api/* routes are required to pass the middleware auth check.
const PUBLIC_API_ROUTES = [
  "/api/events/metadata",
  "/api/events/scene",
  "/api/compete/join",
  "/api/compete/create",
  "/api/geocode",
  "/api/waitlist",
  "/api/leaderboard",
  "/api/image-proxy",
  "/api/push/subscribe",
  "/api/push/fcm-token",
];

// PartyKit DO routes that carry their own x-partykit-secret validation. They must
// be reachable without a browser session so the route handler can return 401/403.
const PARTYKIT_SECRET_ROUTES = [
  /^\/api\/compete\/[0-9a-fA-F-]+\/finalize-deadline$/,
];

const STATIC_ASSET_EXTENSIONS = [
  ".webp", ".png", ".jpg", ".jpeg", ".svg", ".ico", ".gif", ".css", ".woff", ".woff2", ".mp3",
];

function isPublicPath(pathname: string): boolean {
  if (PUBLIC_PATHS.includes(pathname)) return true;
  if (pathname.startsWith("/_next/")) return true;
  if (pathname.startsWith("/favicon")) return true;
  if (pathname.startsWith("/prototype")) return true;
  if (pathname.startsWith("/events/")) return true;
  if (PUBLIC_API_ROUTES.some((route) => pathname.startsWith(route))) return true;
  if (PARTYKIT_SECRET_ROUTES.some((route) => route.test(pathname))) return true;
  if (/^\/compete\/[0-9a-f-]{36}\/opengraph-image$/.test(pathname)) return true;
  const lastDot = pathname.lastIndexOf(".");
  if (lastDot !== -1 && STATIC_ASSET_EXTENSIONS.includes(pathname.slice(lastDot).toLowerCase())) {
    return true;
  }
  return false;
}

// MP-FIX-MIDDLEWARE-STATICSKIP-EARLYRETURN-001: narrow subset of isPublicPath()
// checked at the very top of middleware, before createServerClient/getSession(),
// so static assets and infra paths never trigger an auth call. Excludes
// PUBLIC_PATHS, PUBLIC_API_ROUTES, and PARTYKIT_SECRET_ROUTES — those have
// downstream redirect/auth logic that depends on `user` and must remain at
// their existing later position. Reuses STATIC_ASSET_EXTENSIONS (single
// canonical list) — does not duplicate the extension list.
function isStaticOrInfraPath(pathname: string): boolean {
  if (pathname.startsWith("/_next/")) return true;
  if (pathname.startsWith("/favicon")) return true;
  if (pathname.startsWith("/prototype")) return true;
  if (/^\/compete\/[0-9a-f-]{36}\/opengraph-image$/.test(pathname)) return true;
  const lastDot = pathname.lastIndexOf(".");
  if (lastDot !== -1 && STATIC_ASSET_EXTENSIONS.includes(pathname.slice(lastDot).toLowerCase())) {
    return true;
  }
  return false;
}

// The PKCE code-verifier cookie (sb-<ref>-auth-token-code-verifier) is written
// by signInWithOAuth() before redirect and read by /auth/callback during
// exchangeCodeForSession. It shares the "sb-" prefix with auth-token cookies
// but must NEVER be cleared by the poisoned-cookie breaker — deleting it
// mid-flow makes the OAuth callback fail with "PKCE code verifier not found"
// and lands the user back on "/" with error=auth_failed. The suffix matches
// @supabase/ssr's own check (cookies.js: key.endsWith("-code-verifier")).
function isPkceVerifierCookie(name: string): boolean {
  return name.startsWith("sb-") && name.endsWith("-code-verifier");
}

// Edge-Middleware equivalent of supabaseBrowser.ts forceClearAuthStorage()
// (MP-FIX-MIDDLEWARE-AUTHCIRCUITBREAKER-001). Module-level in-memory state is
// NOT reliable across Edge Middleware isolates (see Step 1 findings), so the
// circuit-breaker is stateless per-request: when a request carries an sb-
// auth cookie but getSession() yields no session, the cookie is provably
// poisoned/stale and is cleared from the response on the FIRST failure so
// the next navigation makes no refresh attempt. Uses the same cookie domain
// as the setAll handler below; no document.cookie (unavailable at Edge).
function clearPoisonedAuthCookies(
  response: NextResponse,
  requestCookies: { name: string; value: string }[],
  authCookieDomain: string | undefined
): void {
  const cookieDomain = authCookieDomain ? { domain: authCookieDomain } : {};
  for (const { name } of requestCookies) {
    if (name.startsWith("sb-") && !isPkceVerifierCookie(name)) {
      response.cookies.set(name, "", {
        ...cookieDomain,
        path: "/",
        expires: new Date(0),
      });
    }
  }
}

export async function middleware(request: NextRequest) {
  // Build a mutable response object that Supabase can write refreshed cookies onto.
  let response = NextResponse.next({ request });

  const { pathname } = request.nextUrl;
  // MP-FIX-MIDDLEWARE-STATICSKIP-EARLYRETURN-001: static assets and infra
  // paths never need a session — return before createServerClient/getSession()
  // so a poisoned cookie can't trigger AuthApiError on every asset request.
  if (isStaticOrInfraPath(pathname)) {
    return response;
  }

  // DOMAIN-MIGRATE-DIGTHEPAST-1114-001: derive the auth-cookie Domain from
  // the actual request host. x-forwarded-host carries the original
  // client-facing host on Vercel (it survives internal rewrites/aliases);
  // fall back to nextUrl.hostname. authCookieDomainForHost returns undefined
  // outside production and for non-allowlisted hosts, keeping dev and
  // *.vercel.app previews host-only.
  const requestHost =
    request.headers.get("x-forwarded-host")?.split(",")[0].trim() ||
    request.nextUrl.hostname;
  const authCookieDomain = authCookieDomainForHost(requestHost);

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          response = NextResponse.next({ request });
          // Mirror the client-side cookie domain (see supabaseBrowser.ts):
          // share auth cookies across apex and www in production so the
          // vercel.json apex→www 308 does not drop the session on
          // soft-navigation RSC fetches. Omitted in dev for localhost.
          const cookieDomain = authCookieDomain ? { domain: authCookieDomain } : {};
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, { ...options, ...cookieDomain })
          );
        },
      },
    }
  );

  // FLAG: middleware previously used the user-refreshing auth call here, which
  // holds the GoTrue shared mutex. Per the project auth-session resilience
  // rule, we now use a single getSession() call with a bounded timeout. A
  // timeout is treated as "no valid session" and falls through to the
  // existing null-session path.
  const SESSION_TIMEOUT_MS = 5000;
  // Distinguish a timeout (transient slow-network signal — cookie may still
  // be valid, so we must NOT clear it) from a real getSession() resolution
  // that returned null (cookie present but no session => poisoned) and from
  // a getSession() rejection (e.g. AuthApiError refresh_token_already_used —
  // also provably poisoned). A bare module-level counter is unreliable
  // across Edge isolates, so the breaker is stateless: clear on the first
  // real null-with-cookie or auth-error-with-cookie failure.
  let sessionTimedOut = false;
  let sessionAuthError = false;
  const sessionResult = await Promise.race([
    supabase.auth.getSession().catch(() => {
      // A thrown/rejected getSession() means the stored refresh token is
      // provably bad (same treatment as a real null resolution, but tracked
      // distinctly from the timeout case above — timeout must NOT clear).
      sessionAuthError = true;
      return { data: { session: null }, error: null };
    }),
    new Promise<{ data: { session: null } }>((resolve) =>
      setTimeout(() => {
        sessionTimedOut = true;
        resolve({ data: { session: null } });
      }, SESSION_TIMEOUT_MS)
    ),
  ]);
  const user = sessionResult.data.session?.user ?? null;

  // Stateless circuit-breaker: a request carrying an sb- auth cookie whose
  // real (non-timeout) getSession() returned no session or threw an auth
  // error is holding a poisoned/stale token that will re-trigger Supabase's
  // refresh endpoint on every navigation. Clear it from the response now so
  // the next navigation has no stored token and makes no refresh call.
  // Applied to the shared `response` (covers all `return response` paths)
  // and re-applied to the /login redirect below, which builds a fresh
  // NextResponse that would otherwise drop the clear and keep the loop
  // alive on protected routes.
  const requestCookies = request.cookies.getAll();
  const poisonedAuthCookie =
    !sessionTimedOut &&
    (sessionAuthError || !user) &&
    requestCookies.some(
      ({ name }) => name.startsWith("sb-") && !isPkceVerifierCookie(name)
    );
  if (poisonedAuthCookie) {
    clearPoisonedAuthCookies(response, requestCookies, authCookieDomain);
  }

  // Root path: signed-in users go to /home. Signed-out users see the
  // public landing page rendered by src/app/page.tsx (handled below by
  // falling through to isPublicPath).
  if (pathname === "/" && user) {
    return NextResponse.redirect(new URL("/home", request.url), 307);
  }

  // Authenticated users visiting /login are redirected to their destination
  // instead of seeing the AuthModal. This prevents redundant OAuth flows when
  // a user already has a valid session (e.g. after a callback redirect loop
  // or direct navigation to /login while signed in).
  if (pathname === "/login" && user) {
    const safeNext = safeNextPath(request.nextUrl.searchParams.get("next"));
    const nextPath = safeNext !== "/" ? safeNext : "/home";
    return NextResponse.redirect(new URL(nextPath, request.url), 302);
  }

  if (isPublicPath(pathname)) {
    return response;
  }

  // Server-to-server calls from the PartyKit Durable Object carry a valid
  // x-partykit-secret header. These are legitimate service calls (cold-start
  // session load, join/state mutations) with no browser session cookie, so
  // they must NOT be redirected to /login. Routes whose handlers also
  // validate this secret (e.g. /api/compete/[gameId]/join) keep their own
  // enforcement; this only skips the middleware redirect for the secret path.
  if (verifyPartyKitSecret(request.headers.get("x-partykit-secret"))) {
    return response;
  }

  // Cron routes authenticate with their own CRON_SECRET bearer check
  // (Vercel Cron sends no Supabase session). See
  // src/app/api/cron/apply-ai-schedule-changes/route.ts.
  if (pathname.startsWith("/api/cron")) {
    return response;
  }

  // Dev-only admin gate bypass (AIP-FIX-ADMINGATE-LOCALHOSTBYPASS-001): only
  // active when NODE_ENV !== "production"; Vercel production and preview
  // builds always set NODE_ENV="production", so this cannot leak there.
  const isAdminPath =
    pathname.startsWith("/admin") || pathname.startsWith("/api/admin");
  if (isAdminPath && process.env.NODE_ENV !== "production") {
    return response;
  }

  if (!user) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", pathname);
    const loginRedirect = NextResponse.redirect(loginUrl);
    // Re-apply the poisoned-cookie clear to the fresh redirect response;
    // NextResponse.redirect() does not inherit cookies set on `response`.
    if (poisonedAuthCookie) {
      clearPoisonedAuthCookies(loginRedirect, requestCookies, authCookieDomain);
    }
    return loginRedirect;
  }

  if (pathname.startsWith("/admin") || pathname.startsWith("/api/admin")) {
    const verifiedIdentity = await getVerifiedAuthIdentity(supabase.auth);
    if (!verifiedIdentity) {
      if (pathname.startsWith("/api/admin")) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      return NextResponse.redirect(new URL("/", request.url));
    }

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", verifiedIdentity.id)
      .maybeSingle();

    const isAdmin = !profileError && profile?.role === "admin";
    if (!isAdmin) {
      if (pathname.startsWith("/api/admin")) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      return NextResponse.redirect(new URL("/", request.url));
    }
  }

  return response;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimisation)
     * - favicon.ico
     */
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};
