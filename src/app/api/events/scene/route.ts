import { NextRequest, NextResponse } from "next/server";
import { dbPool } from "@/server/db";
import { isUuid } from "@/core/isUuid";

export const dynamic = "force-dynamic";

/** Public: is this event a period scene (no single documented moment)? */
export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id");
  if (!id || !isUuid(id)) {
    return NextResponse.json({ error: "id must be a uuid" }, { status: 400 });
  }
  const { rows } = await dbPool.query<{ event_kind: string }>(
    "SELECT event_kind FROM events WHERE id = $1",
    [id]
  );
  return NextResponse.json({ scene: rows[0]?.event_kind === "scene" });
}
