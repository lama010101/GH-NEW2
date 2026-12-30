// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  query: vi.fn(),
  clientQuery: vi.fn(),
  upload: vi.fn(),
}));

vi.mock("@/core/adminAuth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/server/db", () => ({
  getDbPool: () => ({
    query: mocks.query,
    connect: async () => ({ query: mocks.clientQuery, release: () => undefined }),
  }),
}));
vi.mock("@/core/imageGen/store", async (original) => ({
  ...(await original<typeof import("@/core/imageGen/store")>()),
  ensureEventImagesBucket: async () => undefined,
  uploadToEventImagesBucket: mocks.upload,
}));

import { POST } from "./route";

const EVENT_ID = "11111111-1111-4111-8111-111111111111";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);

function request(bytes: Uint8Array<ArrayBuffer>, restore = "true") {
  const form = new FormData();
  form.set("event_id", EVENT_ID);
  form.set("file", new Blob([bytes]), "a.jpg");
  form.set("restore", restore);
  return new Request("http://test/upload", { method: "POST", body: form });
}

describe("POST /api/admin/generator/upload", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue({ user: { id: "admin" } });
    mocks.query.mockResolvedValue({ rows: [{ id: EVENT_ID }] });
    mocks.clientQuery.mockResolvedValue({ rows: [] });
    mocks.upload.mockResolvedValue("https://supa.example/a.jpg");
  });

  it("rejects an unauthenticated request before touching db or storage", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));
    const res = await POST(request(JPEG));
    expect(res.status).toBe(401);
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("rejects bytes that are not an image", async () => {
    const res = await POST(request(new Uint8Array([1, 2, 3, 4])));
    expect(res.status).toBe(400);
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("inserts a new primary image and never deletes", async () => {
    const res = await POST(request(JPEG));
    expect(res.status).toBe(200);
    const sql = mocks.clientQuery.mock.calls.map((c) => String(c[0])).join("\n");
    expect(sql).toContain("INSERT INTO images");
    expect(sql).toContain("- 1)");
    expect(sql).toContain("retired_at = NULL");
    expect(sql).not.toMatch(/DELETE/i);
    expect(mocks.upload.mock.calls[0]?.[0]).toMatch(`events/${EVENT_ID}/`);
  });

  it("leaves retirement alone when restore is off", async () => {
    await POST(request(JPEG, "false"));
    const sql = mocks.clientQuery.mock.calls.map((c) => String(c[0])).join("\n");
    expect(sql).not.toContain("retired_at = NULL");
  });
});
