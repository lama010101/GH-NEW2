import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const PROJECT_ROOT = resolve(__dirname, "..", "..", "..");

function imageTags(relativePath: string): string[] {
  const source = readFileSync(resolve(PROJECT_ROOT, relativePath), "utf-8");
  return source.match(/<Image\b[\s\S]*?\/>/g) ?? [];
}

describe("events image optimization bypass", () => {
  it.each([
    ["src/app/events/EventCard.tsx", 1],
    ["src/app/events/HeroImage.tsx", 2],
  ])("%s renders %i Image tags, each unoptimized", (relativePath, expectedCount) => {
    const tags = imageTags(relativePath);
    expect(tags).toHaveLength(expectedCount);
    for (const tag of tags) {
      expect(tag).toMatch(/\bunoptimized\b/);
    }
  });
});
