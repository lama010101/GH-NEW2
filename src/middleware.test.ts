import { describe, it, expect, beforeEach, vi } from "vitest";

// ── Mocks ──────────────────────────────────────────────────────────

// Mock @supabase/ssr so createServerClient returns a controllable client.
vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => ({
    auth: {
      getSession: vi.fn(),
    },
  })),
}));

// Mock partykitAuth so verifyPartyKitSecret returns false by default.
vi.mock("@/server/partykitAuth", () => ({
  verifyPartyKitSecret: vi.fn(() => false),
}));

// Mock next/server to capture redirects and pass-through responses.
// We avoid importing the real NextResponse/NextRequest because they
// require a full Next.js server runtime.
const redirectCalls: { url: string; status: number }[] = [];
const nextCalls: { request?: unknown }[] = [];
// Captures every response.cookies.set() so tests can assert which cookies the
// poisoned-auth-cookie breaker expires (and which it must preserve).
const cookieSetCalls: { name: string; value: string; options?: unknown }[] = [];

vi.mock("next/server", () => {
  const mockCookies = {
    set: vi.fn((name: string, value: string, options?: unknown) => {
      cookieSetCalls.push({ name, value, options });
    }),
    getAll: vi.fn(() => []),
  };
  return {
    NextResponse: {
      redirect: vi.fn((url: URL, status?: number) => {
        const entry = { url: url.toString(), status: status ?? 307 };
        redirectCalls.push(entry);
        return {
          status: entry.status,
          headers: { get: (name: string) => (name === "location" ? entry.url : null) },
          cookies: mockCookies,
        };
      }),
      next: vi.fn((opts?: { request?: unknown }) => {
        nextCalls.push(opts ?? {});
        return {
          status: 200,
          headers: { get: () => null },
          cookies: mockCookies,
        };
      }),
    },
    // NextRequest is only used as a type in the middleware signature.
    // We pass a plain object cast to any at call sites.
  };
});

// ── Helpers ────────────────────────────────────────────────────────

function createMockRequest(
  pathname: string,
  options?: {
    searchParams?: Record<string, string>;
    cookies?: Record<string, string>;
    headers?: Record<string, string>;
  }
) {
  const baseUrl = "https://www.digthepast.org";
  const fullUrl = new URL(baseUrl + pathname);
  if (options?.searchParams) {
    for (const [key, value] of Object.entries(options.searchParams)) {
      fullUrl.searchParams.set(key, value);
    }
  }
  return {
    url: fullUrl.toString(),
    nextUrl: fullUrl,
    cookies: {
      getAll: () =>
        Object.entries(options?.cookies ?? {}).map(([name, value]) => ({ name, value })),
      get: (name: string) => {
        const v = options?.cookies?.[name];
        return v !== undefined ? { value: v } : undefined;
      },
      set: vi.fn(),
    },
    headers: {
      get: (name: string) => options?.headers?.[name.toLowerCase()] ?? null,
    },
  } as any;
}

async function loadMiddleware() {
  const mod = await import("./middleware");
  return mod.middleware;
}

async function getMockCreateServerClient() {
  const mod = await import("@supabase/ssr");
  return mod.createServerClient as unknown as ReturnType<typeof vi.fn>;
}

beforeEach(async () => {
  vi.resetModules();
  redirectCalls.length = 0;
  nextCalls.length = 0;
  cookieSetCalls.length = 0;

  // Set up env vars that middleware reads.
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";

  // Default: getSession returns no session.
  const createServerClient = await getMockCreateServerClient();
  createServerClient.mockReturnValue({
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
    },
  });
});

// ── Tests ──────────────────────────────────────────────────────────

describe("middleware redirect logic — KC-007", () => {
  describe("authenticated user visiting /login", () => {
    it("redirects to /home when no ?next param", async () => {
      const middleware = await loadMiddleware();
      const createServerClient = await getMockCreateServerClient();
      createServerClient.mockReturnValue({
        auth: {
          getSession: vi.fn().mockResolvedValue({
            data: { session: { user: { id: "user-1" } } },
          }),
        },
      });

      const req = createMockRequest("/login");
      await middleware(req);

      expect(redirectCalls).toHaveLength(1);
      expect(redirectCalls[0].url).toContain("/home");
      expect(redirectCalls[0].status).toBe(302);
    });

    it("redirects to ?next param when next is a valid internal path", async () => {
      const middleware = await loadMiddleware();
      const createServerClient = await getMockCreateServerClient();
      createServerClient.mockReturnValue({
        auth: {
          getSession: vi.fn().mockResolvedValue({
            data: { session: { user: { id: "user-1" } } },
          }),
        },
      });

      const req = createMockRequest("/login", {
        searchParams: { next: "/account" },
      });
      await middleware(req);

      expect(redirectCalls).toHaveLength(1);
      expect(redirectCalls[0].url).toContain("/account");
    });

    it("redirects to /home when ?next is '/' (root)", async () => {
      const middleware = await loadMiddleware();
      const createServerClient = await getMockCreateServerClient();
      createServerClient.mockReturnValue({
        auth: {
          getSession: vi.fn().mockResolvedValue({
            data: { session: { user: { id: "user-1" } } },
          }),
        },
      });

      const req = createMockRequest("/login", {
        searchParams: { next: "/" },
      });
      await middleware(req);

      expect(redirectCalls).toHaveLength(1);
      expect(redirectCalls[0].url).toContain("/home");
    });

    it("redirects to /home when ?next is an external URL (open redirect prevention)", async () => {
      const middleware = await loadMiddleware();
      const createServerClient = await getMockCreateServerClient();
      createServerClient.mockReturnValue({
        auth: {
          getSession: vi.fn().mockResolvedValue({
            data: { session: { user: { id: "user-1" } } },
          }),
        },
      });

      const req = createMockRequest("/login", {
        searchParams: { next: "https://evil.com" },
      });
      await middleware(req);

      expect(redirectCalls).toHaveLength(1);
      // The middleware checks startsWith("/") — "https://evil.com" does not
      // start with "/", so it falls back to "/home".
      expect(redirectCalls[0].url).toContain("/home");
    });

    it("redirects to /home when ?next uses a protocol-relative URL", async () => {
      const middleware = await loadMiddleware();
      const createServerClient = await getMockCreateServerClient();
      createServerClient.mockReturnValue({
        auth: {
          getSession: vi.fn().mockResolvedValue({
            data: { session: { user: { id: "user-1" } } },
          }),
        },
      });

      const req = createMockRequest("/login", {
        searchParams: { next: "//evil.example" },
      });
      await middleware(req);

      expect(redirectCalls).toHaveLength(1);
      const redirected = new URL(redirectCalls[0].url);
      expect(redirected.origin).toBe("https://www.digthepast.org");
      expect(redirected.pathname).toBe("/home");
    });

    it("redirects to /home when ?next uses a backslash host escape", async () => {
      const middleware = await loadMiddleware();
      const createServerClient = await getMockCreateServerClient();
      createServerClient.mockReturnValue({
        auth: {
          getSession: vi.fn().mockResolvedValue({
            data: { session: { user: { id: "user-1" } } },
          }),
        },
      });

      const req = createMockRequest("/login", {
        searchParams: { next: "/\\evil.example" },
      });
      await middleware(req);

      expect(redirectCalls).toHaveLength(1);
      const redirected = new URL(redirectCalls[0].url);
      expect(redirected.origin).toBe("https://www.digthepast.org");
      expect(redirected.pathname).toBe("/home");
    });
  });

  describe("authenticated user visiting / (landing page)", () => {
    it("redirects to /home", async () => {
      const middleware = await loadMiddleware();
      const createServerClient = await getMockCreateServerClient();
      createServerClient.mockReturnValue({
        auth: {
          getSession: vi.fn().mockResolvedValue({
            data: { session: { user: { id: "user-1" } } },
          }),
        },
      });

      const req = createMockRequest("/");
      await middleware(req);

      expect(redirectCalls).toHaveLength(1);
      expect(redirectCalls[0].url).toContain("/home");
      expect(redirectCalls[0].status).toBe(307);
    });
  });

  describe("unauthenticated user visiting protected route", () => {
    it("redirects to /login with ?next param preserving the original path", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/home");
      await middleware(req);

      expect(redirectCalls).toHaveLength(1);
      expect(redirectCalls[0].url).toContain("/login");
      expect(redirectCalls[0].url).toContain("next=%2Fhome");
    });

    it("redirects to /login when visiting /account", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/account");
      await middleware(req);

      expect(redirectCalls).toHaveLength(1);
      expect(redirectCalls[0].url).toContain("/login");
      expect(redirectCalls[0].url).toContain("next=%2Faccount");
    });
  });

  describe("unauthenticated user visiting public paths", () => {
    it("passes through /login without redirect", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/login");
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
      expect(nextCalls).toHaveLength(1);
    });

    it("passes through /help without redirect", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/help");
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
      expect(nextCalls).toHaveLength(1);
    });

    it("passes through /auth/callback without redirect", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/auth/callback");
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
      expect(nextCalls).toHaveLength(1);
    });

    it("passes through /how-we-work without redirect", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/how-we-work");
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
      expect(nextCalls).toHaveLength(1);
    });

    it("redirects bare /api/events to /login (route removed, not public)", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/api/events");
      await middleware(req);

      expect(redirectCalls).toHaveLength(1);
      expect(redirectCalls[0].url).toContain("/login");
      expect(redirectCalls[0].url).toContain("next=%2Fapi%2Fevents");
    });

    it("bare /api/events is NOT public while /api/events/metadata IS", async () => {
      const middleware = await loadMiddleware();

      const bareReq = createMockRequest("/api/events");
      await middleware(bareReq);

      expect(redirectCalls).toHaveLength(1);
      expect(redirectCalls[0].url).toContain("/login");

      redirectCalls.length = 0;
      nextCalls.length = 0;

      const metaReq = createMockRequest("/api/events/metadata");
      await middleware(metaReq);

      expect(redirectCalls).toHaveLength(0);
      expect(nextCalls).toHaveLength(1);
    });

    it("passes through /sitemap.xml without redirect", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/sitemap.xml");
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
      expect(nextCalls).toHaveLength(1);
    });

    it("passes through /robots.txt without redirect", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/robots.txt");
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
      expect(nextCalls).toHaveLength(1);
    });

    it("passes through /events without redirect", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/events");
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
      expect(nextCalls).toHaveLength(1);
    });

    it("passes through /events/:slug without redirect", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/events/some-event-slug-1900");
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
      expect(nextCalls).toHaveLength(1);
    });

    it("does not pass through /eventsX (prefix must include slash)", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/eventsx");
      await middleware(req);

      expect(redirectCalls).toHaveLength(1);
    });

    it("passes through static assets (.png, .css, etc.)", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/images/logo.png");
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
    });

    it("passes through _next/ paths", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/_next/static/chunk.js");
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
    });
  });

  describe("authenticated user visiting protected route", () => {
    it("passes through /home without redirect", async () => {
      const middleware = await loadMiddleware();
      const createServerClient = await getMockCreateServerClient();
      createServerClient.mockReturnValue({
        auth: {
          getSession: vi.fn().mockResolvedValue({
            data: { session: { user: { id: "user-1" } } },
          }),
        },
      });

      const req = createMockRequest("/home");
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
      expect(nextCalls).toHaveLength(1);
    });

    it("passes through /account without redirect", async () => {
      const middleware = await loadMiddleware();
      const createServerClient = await getMockCreateServerClient();
      createServerClient.mockReturnValue({
        auth: {
          getSession: vi.fn().mockResolvedValue({
            data: { session: { user: { id: "user-1" } } },
          }),
        },
      });

      const req = createMockRequest("/account");
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
    });
  });

  describe("root path public landing", () => {
    it("passes through / for an unauthenticated visitor", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/");
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
    });

    it("passes through / even with a stale admin query param", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/", {
        searchParams: { admin: "any-token" },
      });
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
    });

    it("passes through / even with a stale gh_admin_bypass cookie", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/", {
        cookies: { gh_admin_bypass: "1" },
      });
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
    });
  });

  describe("session read timeout", () => {
    it("falls back to the null-session code path when getSession exceeds the timeout", async () => {
      vi.useFakeTimers();
      const middleware = await loadMiddleware();
      const createServerClient = await getMockCreateServerClient();
      createServerClient.mockReturnValue({
        auth: {
          getSession: vi.fn(() => new Promise(() => {})), // never resolves
        },
      });

      const req = createMockRequest("/home");
      const middlewarePromise = middleware(req);

      vi.advanceTimersByTime(5000);
      await middlewarePromise;

      expect(redirectCalls).toHaveLength(1);
      expect(redirectCalls[0].url).toContain("/login");
      expect(redirectCalls[0].url).toContain("next=%2Fhome");

      vi.useRealTimers();
    });
  });


  describe("admin gate verified identity", () => {
    function mockSupabaseIdentity({
      sessionUserId,
      verifiedUserId,
    }: {
      sessionUserId: string;
      verifiedUserId: string;
    }) {
      return {
        auth: {
          getSession: vi.fn().mockResolvedValue({
            data: { session: { user: { id: sessionUserId } } },
          }),
          getClaims: vi.fn().mockResolvedValue({
            data: { claims: { sub: verifiedUserId, email: verifiedUserId + "@example.com" } },
            error: null,
          }),
        },
        from: vi.fn(() => ({
          select: vi.fn(() => ({
            eq: vi.fn((_column: string, id: string) => ({
              maybeSingle: vi.fn().mockResolvedValue({
                data: { role: id === "admin-user" ? "admin" : "player" },
                error: null,
              }),
            })),
          })),
        })),
      };
    }

    it("rejects a valid guest token when the stored session user id is forged as an admin", async () => {
      vi.stubEnv("NODE_ENV", "production");
      try {
        const middleware = await loadMiddleware();
        const createServerClient = await getMockCreateServerClient();
        createServerClient.mockReturnValue(
          mockSupabaseIdentity({ sessionUserId: "admin-user", verifiedUserId: "guest-user" })
        );

        const req = createMockRequest("/admin/dashboard");
        await middleware(req);

        expect(redirectCalls).toHaveLength(1);
        expect(new URL(redirectCalls[0].url).pathname).toBe("/");
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("allows a real admin whose verified identity matches the admin profile", async () => {
      vi.stubEnv("NODE_ENV", "production");
      try {
        const middleware = await loadMiddleware();
        const createServerClient = await getMockCreateServerClient();
        createServerClient.mockReturnValue(
          mockSupabaseIdentity({ sessionUserId: "admin-user", verifiedUserId: "admin-user" })
        );

        const req = createMockRequest("/admin/dashboard");
        await middleware(req);

        expect(redirectCalls).toHaveLength(0);
        expect(nextCalls).toHaveLength(1);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  describe("PartyKit secret bypass", () => {
    it("passes through when valid x-partykit-secret header is present", async () => {
      const { verifyPartyKitSecret } = await import("@/server/partykitAuth");
      (verifyPartyKitSecret as any).mockReturnValue(true);

      const middleware = await loadMiddleware();
      const req = createMockRequest("/api/compete/update", {
        headers: { "x-partykit-secret": "valid-secret" },
      });
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
    });
  });

  describe("PKCE code-verifier cookie preservation — AUTH-FIX-PKCEVERIFIER-PRESERVE-1007-001", () => {
    const VERIFIER = "sb-testref-auth-token-code-verifier";

    beforeEach(async () => {
      // The "PartyKit secret bypass" test above leaves the mock returning true;
      // restore the default so these cases exercise the normal session path.
      const { verifyPartyKitSecret } = await import("@/server/partykitAuth");
      (verifyPartyKitSecret as any).mockReturnValue(false);
    });

    it("(1) verifier-only request on a public path emits no sb- cookie expiry", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/", {
        cookies: { [VERIFIER]: "pkce-verifier-value" },
      });
      await middleware(req);

      expect(redirectCalls).toHaveLength(0);
      expect(cookieSetCalls.some((c) => c.name.startsWith("sb-"))).toBe(false);
    });

    it("(2) verifier-only request on a protected path redirects to /login without expiring the verifier", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/home", {
        cookies: { [VERIFIER]: "pkce-verifier-value" },
      });
      await middleware(req);

      expect(redirectCalls).toHaveLength(1);
      expect(redirectCalls[0].url).toContain("/login");
      expect(cookieSetCalls.some((c) => c.name === VERIFIER)).toBe(false);
    });

    it("(3) stale auth-token + verifier: auth-token is expired, verifier is preserved", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/home", {
        cookies: {
          "sb-testref-auth-token": "stale-token",
          [VERIFIER]: "pkce-verifier-value",
        },
      });
      await middleware(req);

      expect(
        cookieSetCalls.some((c) => c.name === "sb-testref-auth-token" && c.value === "")
      ).toBe(true);
      expect(cookieSetCalls.some((c) => c.name === VERIFIER)).toBe(false);
    });

    it("(4) regression: stale auth-token only is still expired", async () => {
      const middleware = await loadMiddleware();

      const req = createMockRequest("/", {
        cookies: { "sb-testref-auth-token": "stale-token" },
      });
      await middleware(req);

      expect(
        cookieSetCalls.some((c) => c.name === "sb-testref-auth-token" && c.value === "")
      ).toBe(true);
    });
  });
});
