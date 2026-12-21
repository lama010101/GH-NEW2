import { describe, expect, it } from "vitest";
import { SUPABASE_IMAGE_ORIGIN, SUPABASE_IMAGE_PATH_PREFIX } from "@/core/mediaHost";
import { toProxiedImageUrl } from "./imageProxy";

describe("toProxiedImageUrl", () => {
  it("routes HTTPS Firebase Storage URLs through the image proxy", () => {
    const firebaseUrl = "https://firebasestorage.googleapis.com/v0/b/historify-ai.firebasestorage.app/o/events%2Fevent-1.jpg?alt=media";

    expect(toProxiedImageUrl(firebaseUrl)).toBe(
      `/api/image-proxy?url=${encodeURIComponent(firebaseUrl)}`,
    );
  });

  it("returns Supabase event-image URLs unchanged for direct browser loading", () => {
    const supabaseUrl = `${SUPABASE_IMAGE_ORIGIN}${SUPABASE_IMAGE_PATH_PREFIX}events/event-1.jpg`;

    expect(toProxiedImageUrl(supabaseUrl)).toBe(supabaseUrl);
  });

  it("keeps existing pass-through behavior for local, non-Firebase, and non-HTTPS URLs", () => {
    expect(toProxiedImageUrl("/api/image-proxy?url=x")).toBe("/api/image-proxy?url=x");
    expect(toProxiedImageUrl("https://example.com/image.jpg")).toBe("https://example.com/image.jpg");
    expect(toProxiedImageUrl("http://firebasestorage.googleapis.com/image.jpg")).toBe(
      "http://firebasestorage.googleapis.com/image.jpg",
    );
    expect(toProxiedImageUrl(null)).toBeNull();
    expect(toProxiedImageUrl(undefined)).toBeUndefined();
  });
});
