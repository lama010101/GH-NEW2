import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/core/supabaseServer", () => ({
  createAuthenticatedServerClient: vi.fn(),
}));

async function getMockCreateAuthenticatedServerClient() {
  const mod = await import("@/core/supabaseServer");
  return mod.createAuthenticatedServerClient as unknown as ReturnType<typeof vi.fn>;
}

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

async function loadRequireAdmin() {
  const mod = await import("./adminAuth");
  return mod.requireAdmin;
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
});

describe("requireAdmin verified identity", () => {
  it("rejects a valid guest token when the stored session user id is forged as an admin", async () => {
    const requireAdmin = await loadRequireAdmin();
    const createAuthenticatedServerClient = await getMockCreateAuthenticatedServerClient();
    createAuthenticatedServerClient.mockReturnValue(
      mockSupabaseIdentity({ sessionUserId: "admin-user", verifiedUserId: "guest-user" })
    );

    await expect(requireAdmin()).rejects.toThrow("Forbidden");
  }, 10000);

  it("allows a real admin whose verified identity matches the admin profile", async () => {
    const requireAdmin = await loadRequireAdmin();
    const createAuthenticatedServerClient = await getMockCreateAuthenticatedServerClient();
    createAuthenticatedServerClient.mockReturnValue(
      mockSupabaseIdentity({ sessionUserId: "admin-user", verifiedUserId: "admin-user" })
    );

    await expect(requireAdmin()).resolves.toMatchObject({
      user: { id: "admin-user" },
    });
  });
});
