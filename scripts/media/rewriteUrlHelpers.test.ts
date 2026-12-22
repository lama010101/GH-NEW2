import { describe, expect, it } from "vitest";
import {
  buildRewriteMapping,
  planForwardRewrite,
  planRollbackRewrite,
  planSessionPlayerForward,
  planSessionPlayerRollback,
} from "./rewriteUrlHelpers";
import { extractFirebaseObjectPath } from "./firebaseCopyHelpers";

const fb = (objectPath: string) =>
  `https://firebasestorage.googleapis.com/v0/b/bucket/o/${encodeURIComponent(objectPath)}?alt=media&token=secret-token`;
const sb = (key: string) =>
  `https://gzvixlvkwjsrtmtybtkf.supabase.co/storage/v1/object/public/event-images/${key}`;

describe("extractFirebaseObjectPath rewrite prerequisite", () => {
  it("extracts decoded object paths and ignores download tokens", () => {
    expect(extractFirebaseObjectPath(fb("images/a shared image.jpg"))).toBe("images/a shared image.jpg");
  });
});

describe("buildRewriteMapping", () => {
  it("maps firebase object paths to new urls and deduplicates repeated manifest rows", () => {
    const objectPath = "images/shared.jpg";
    const mapping = buildRewriteMapping([
      { table: "image", row_id: "one", old_url: fb(objectPath), key: "events/one.webp", new_url: sb("events/one.webp"), status: "copied" },
      { table: "image", row_id: "one", old_url: fb(objectPath), key: "events/one.webp", new_url: sb("events/one.webp"), status: "skipped-identical" },
    ]);
    expect(mapping.size).toBe(1);
    expect(mapping.get(objectPath)).toEqual({ objectPath, key: "events/one.webp", newUrl: sb("events/one.webp") });
  });

  it("handles eight shared-path pairs by object path rather than row id", () => {
    const lines = [];
    for (let i = 0; i < 8; i++) {
      const objectPath = `images/shared-${i}.jpg`;
      lines.push(
        { table: "image", row_id: `canonical-${i}`, old_url: fb(objectPath), key: `events/canonical-${i}.webp`, new_url: sb(`events/canonical-${i}.webp`), status: "copied" },
        { table: "image", row_id: `duplicate-${i}`, old_url: fb(objectPath), key: `events/canonical-${i}.webp`, new_url: sb(`events/canonical-${i}.webp`), status: "skipped-identical" },
      );
    }
    const mapping = buildRewriteMapping(lines);
    expect(mapping.size).toBe(8);
    expect(planForwardRewrite(fb("images/shared-3.jpg"), mapping)).toMatchObject({ kind: "update", newUrl: sb("events/canonical-3.webp") });
  });

  it("ignores failed rows without a usable new_url when a valid row exists", () => {
    const objectPath = "images/retry.jpg";
    const mapping = buildRewriteMapping([
      { table: "image", row_id: "r", old_url: fb(objectPath), key: "events/r.webp", new_url: null, status: "failed" },
      { table: "image", row_id: "r", old_url: fb(objectPath), key: "events/r.webp", new_url: sb("events/r.webp"), status: "skipped-identical" },
    ]);
    expect(mapping.get(objectPath)?.newUrl).toBe(sb("events/r.webp"));
  });

  it("throws on conflicting valid mappings for one object path", () => {
    const objectPath = "images/conflict.jpg";
    expect(() => buildRewriteMapping([
      { table: "image", row_id: "a", old_url: fb(objectPath), key: "events/a.webp", new_url: sb("events/a.webp"), status: "copied" },
      { table: "image", row_id: "b", old_url: fb(objectPath), key: "events/b.webp", new_url: sb("events/b.webp"), status: "copied" },
    ])).toThrow(/conflicting manifest mappings/);
  });
});

describe("planForwardRewrite idempotent guard", () => {
  const objectPath = "avatars/a1.jpg";
  const mapping = buildRewriteMapping([
    { table: "avatar", row_id: "a1", old_url: fb(objectPath), key: "avatars/a1.webp", new_url: sb("avatars/a1.webp"), status: "copied" },
  ]);

  it("plans an update only for a firebase url with a mapping", () => {
    expect(planForwardRewrite(fb(objectPath), mapping)).toEqual({
      kind: "update",
      objectPath,
      key: "avatars/a1.webp",
      newUrl: sb("avatars/a1.webp"),
    });
  });

  it("is a no-op after the row already points at the supabase url", () => {
    expect(planForwardRewrite(sb("avatars/a1.webp"), mapping)).toEqual({ kind: "noop", reason: "not-firebase-url" });
  });

  it("fails closed when a firebase object path has no mapping", () => {
    expect(planForwardRewrite(fb("avatars/missing.jpg"), mapping)).toEqual({
      kind: "missing-mapping",
      objectPath: "avatars/missing.jpg",
    });
  });
});

describe("session_players mapping", () => {
  const objectPath = "avatars/player.jpg";
  const mapping = buildRewriteMapping([
    { table: "avatar", row_id: "player", old_url: fb(objectPath), key: "avatars/player.webp", new_url: sb("avatars/player.webp"), status: "copied" },
  ]);
  const row = { game_id: "game-1", player_id: "player-1", avatar_url: fb(objectPath) };

  it("uses the same object-path mapping as avatars and profiles", () => {
    expect(planSessionPlayerForward(row, mapping)).toEqual({
      kind: "update",
      gameId: "game-1",
      playerId: "player-1",
      objectPath,
      key: "avatars/player.webp",
      newUrl: sb("avatars/player.webp"),
    });
  });

  it("fails closed for an unmapped session_players firebase url", () => {
    expect(planSessionPlayerForward({ ...row, avatar_url: fb("avatars/nope.jpg") }, mapping)).toEqual({
      kind: "missing-mapping",
      gameId: "game-1",
      playerId: "player-1",
      objectPath: "avatars/nope.jpg",
    });
  });
});

describe("planRollbackRewrite rollback guard", () => {
  const oldUrl = fb("avatars/a1.jpg");
  const newUrl = sb("avatars/a1.webp");

  it("restores old_value only when the current value equals new_url", () => {
    expect(planRollbackRewrite(newUrl, oldUrl, newUrl)).toEqual({ kind: "restore", oldUrl });
  });

  it("is a no-op when rollback was already applied", () => {
    expect(planRollbackRewrite(oldUrl, oldUrl, newUrl)).toEqual({ kind: "noop", reason: "already-old-value" });
  });

  it("fails closed when the current value is neither old nor new", () => {
    expect(planRollbackRewrite("https://example.com/other.jpg", oldUrl, newUrl)).toEqual({
      kind: "conflict",
      reason: "current-value-is-neither-old-nor-new",
    });
  });

  it("applies the same rollback guard to session_players rows", () => {
    expect(planSessionPlayerRollback({
      game_id: "game-1",
      player_id: "player-1",
      current_url: newUrl,
      old_url: oldUrl,
    }, newUrl)).toEqual({ kind: "restore", gameId: "game-1", playerId: "player-1", oldUrl });
  });
});
