import { describe, expect, it } from "vitest";
import {
  FIREBASE_IMAGE_HOST,
  imageUrlEligibleSql,
  isAllowedImageUrl,
  SUPABASE_IMAGE_ORIGIN,
  SUPABASE_IMAGE_PATH_PREFIX,
} from "./mediaHost";

const firebaseUrl = `https://${FIREBASE_IMAGE_HOST}/v0/b/historify-ai.firebasestorage.app/o/events%2Fevent-1.jpg?alt=media`;
const supabaseUrl = `${SUPABASE_IMAGE_ORIGIN}${SUPABASE_IMAGE_PATH_PREFIX}events/event-1.jpg`;

describe("isAllowedImageUrl", () => {
  it("allows HTTPS URLs on the Firebase image host", () => {
    expect(isAllowedImageUrl(firebaseUrl)).toBe(true);
  });

  it("allows HTTPS URLs on the Supabase image origin and public event-images prefix", () => {
    expect(isAllowedImageUrl(supabaseUrl)).toBe(true);
  });

  it("denies lookalike hosts instead of matching substrings", () => {
    expect(
      isAllowedImageUrl(
        "https://gzvixlvkwjsrtmtybtkf.supabase.co.evil.com/storage/v1/object/public/event-images/events/event-1.jpg",
      ),
    ).toBe(false);
    expect(isAllowedImageUrl(`https://evil-${FIREBASE_IMAGE_HOST}/image.jpg`)).toBe(false);
  });

  it("denies the wrong Supabase path prefix", () => {
    expect(
      isAllowedImageUrl(
        `${SUPABASE_IMAGE_ORIGIN}/storage/v1/object/public/other-bucket/events/event-1.jpg`,
      ),
    ).toBe(false);
    expect(
      isAllowedImageUrl(
        `${SUPABASE_IMAGE_ORIGIN}/storage/v1/object/public/event-images`,
      ),
    ).toBe(false);
  });

  it("denies non-HTTPS URLs", () => {
    expect(isAllowedImageUrl(firebaseUrl.replace("https://", "http://"))).toBe(false);
    expect(isAllowedImageUrl(supabaseUrl.replace("https://", "http://"))).toBe(false);
  });

  it("denies other hosts and malformed URLs", () => {
    expect(isAllowedImageUrl("https://other-project.supabase.co/storage/v1/object/public/event-images/events/event-1.jpg")).toBe(false);
    expect(isAllowedImageUrl("https://example.com/image.jpg")).toBe(false);
    expect(isAllowedImageUrl("not a url")).toBe(false);
    expect(isAllowedImageUrl("")).toBe(false);
  });
});

describe("imageUrlEligibleSql", () => {
  it("matches either the Firebase host or the Supabase public event-images prefix", () => {
    expect(imageUrlEligibleSql("i")).toBe(
      `(i.url LIKE 'https://${FIREBASE_IMAGE_HOST}/%' OR i.url LIKE '${SUPABASE_IMAGE_ORIGIN}${SUPABASE_IMAGE_PATH_PREFIX}%')`,
    );
  });

  it("accepts lower-case SQL aliases and underscores", () => {
    expect(imageUrlEligibleSql("image_rows_2")).toContain("image_rows_2.url");
  });

  it("rejects aliases that could break out of the SQL fragment", () => {
    for (const alias of ["", "1i", "I", "i.url", "i;drop", "i--", "images i"]) {
      expect(() => imageUrlEligibleSql(alias)).toThrow("Invalid SQL alias");
    }
  });
});
