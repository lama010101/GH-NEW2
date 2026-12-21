import { describe, expect, it } from "vitest";
import {
  dedupeByObjectPath,
  extFromContentType,
  extractFirebaseObjectPath,
  keyForAvatar,
  keyForImage,
  keyForProfileAvatar,
  keyForItem,
  sha256Hex,
  type InventoryItem,
} from "./firebaseCopyHelpers";

// IMG-BUILD-COPYFIREBASE-1221-999 — pure-function proofs. No network, no DB.

const SAMPLE_URL =
  "https://firebasestorage.googleapis.com/v0/b/historify-ai.firebasestorage.app/o/images%2Fabc123_Some_Event.jpg?alt=media&token=deadbeef";

describe("extractFirebaseObjectPath", () => {
  it("decodes the object path and strips the query string", () => {
    expect(extractFirebaseObjectPath(SAMPLE_URL)).toBe("images/abc123_Some_Event.jpg");
  });

  it("decodes percent-encoded spaces and unicode", () => {
    const url =
      "https://firebasestorage.googleapis.com/v0/b/bucket/o/avatars%2Fxy%20z%20caf%C3%A9.png?alt=media&token=t";
    expect(extractFirebaseObjectPath(url)).toBe("avatars/xy z café.png");
  });

  it("returns null for non-firebase hosts", () => {
    expect(extractFirebaseObjectPath("https://im.runware.ai/x/y.jpg")).toBeNull();
    expect(extractFirebaseObjectPath("https://gzvixlvkwjsrtmtybtkf.supabase.co/storage/v1/object/public/event-images/events/a.jpg")).toBeNull();
  });

  it("returns null for malformed urls and non-matching shapes", () => {
    expect(extractFirebaseObjectPath("not a url")).toBeNull();
    expect(extractFirebaseObjectPath("https://firebasestorage.googleapis.com/other/path")).toBeNull();
    expect(extractFirebaseObjectPath("")).toBeNull();
  });
});

describe("extFromContentType", () => {
  it("maps the five supported image types", () => {
    expect(extFromContentType("image/jpeg")).toBe("jpg");
    expect(extFromContentType("image/png")).toBe("png");
    expect(extFromContentType("image/webp")).toBe("webp");
    expect(extFromContentType("image/gif")).toBe("gif");
    expect(extFromContentType("image/avif")).toBe("avif");
  });

  it("tolerates charset parameters and case", () => {
    expect(extFromContentType("image/jpeg; charset=binary")).toBe("jpg");
    expect(extFromContentType("Image/PNG")).toBe("png");
  });

  it("rejects non-image content types (never upload)", () => {
    expect(extFromContentType("text/html")).toBeNull();
    expect(extFromContentType("application/json")).toBeNull();
    expect(extFromContentType("image/svg+xml")).toBeNull();
    expect(extFromContentType("image/tiff")).toBeNull();
    expect(extFromContentType(null)).toBeNull();
    expect(extFromContentType(undefined)).toBeNull();
  });
});

describe("key derivation", () => {
  it("image keys are events/<id>.<ext>", () => {
    expect(keyForImage("abc", "jpg")).toBe("events/abc.jpg");
  });

  it("avatar keys are avatars/<id>.<ext>", () => {
    expect(keyForAvatar("def", "webp")).toBe("avatars/def.webp");
  });

  it("profile-avatar keys are deterministic sha256-based, 32 hex chars", () => {
    const k1 = keyForProfileAvatar("images/x y.jpg", "png");
    const k2 = keyForProfileAvatar("images/x y.jpg", "png");
    expect(k1).toBe(k2);
    expect(k1).toMatch(/^profile-avatars\/[0-9a-f]{32}\.png$/);
    const k3 = keyForProfileAvatar("images/other.jpg", "png");
    expect(k3).not.toBe(k1);
  });

  it("keyForItem dispatches per source", () => {
    const base = { url: "u", objectPath: "images/p.jpg" };
    expect(keyForItem({ ...base, source: "image", rowId: "i1" }, "jpg")).toBe("events/i1.jpg");
    expect(keyForItem({ ...base, source: "avatar", rowId: "a1" }, "jpg")).toBe("avatars/a1.jpg");
    expect(keyForItem({ ...base, source: "profile", rowId: "p1" }, "jpg")).toMatch(/^profile-avatars\//);
  });
});

describe("dedupeByObjectPath", () => {
  const item = (source: InventoryItem["source"], rowId: string, objectPath: string): InventoryItem => ({
    source,
    rowId,
    url: `https://x/${rowId}`,
    objectPath,
  });

  it("keeps the first occurrence per object path", () => {
    const out = dedupeByObjectPath([
      item("image", "i1", "images/shared.jpg"),
      item("avatar", "a1", "images/shared.jpg"),
      item("profile", "p1", "images/shared.jpg"),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].source).toBe("image");
    expect(out[0].rowId).toBe("i1");
  });

  it("keeps distinct object paths", () => {
    const out = dedupeByObjectPath([
      item("image", "i1", "images/a.jpg"),
      item("image", "i2", "images/b.jpg"),
    ]);
    expect(out).toHaveLength(2);
  });

  it("empty input yields empty output", () => {
    expect(dedupeByObjectPath([])).toEqual([]);
  });
});

describe("sha256Hex", () => {
  it("matches the known sha256 of empty input", () => {
    expect(sha256Hex(Buffer.alloc(0))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
  });
});
