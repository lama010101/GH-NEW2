import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { dbPool } from "@/server/db";
import { GET } from "./route";

vi.mock("@/server/db", () => ({ dbPool: { query: vi.fn() } }));

const ID = "11111111-2222-3333-4444-555555555555";
const call = (q: string) => GET(new NextRequest(`http://localhost/api/events/scene${q}`));

beforeEach(() => vi.mocked(dbPool.query).mockReset());

describe("GET /api/events/scene", () => {
  it("rejects a bad id without querying", async () => {
    expect((await call("?id=nope")).status).toBe(400);
    expect(dbPool.query).not.toHaveBeenCalled();
  });

  it.each([["scene", true], ["event", false]])("kind %s -> %s", async (kind, scene) => {
    vi.mocked(dbPool.query).mockResolvedValue({ rows: [{ event_kind: kind }] } as never);
    expect(await (await call(`?id=${ID}`)).json()).toEqual({ scene });
  });
});
