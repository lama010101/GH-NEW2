import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import {
  FIREBASE_IMAGE_HOST,
  SUPABASE_IMAGE_ORIGIN,
  SUPABASE_IMAGE_PATH_PREFIX,
} from "./mediaHost";

type RemotePattern = {
  protocol?: string;
  hostname?: string;
  pathname?: string;
};

function parseRemotePatterns(): RemotePattern[] {
  const source = readFileSync(resolve(process.cwd(), "next.config.mjs"), "utf8");
  const match = source.match(/remotePatterns:\s*(\[[\s\S]*?\n\s*\])\s*,/);
  if (!match) throw new Error("remotePatterns not found in next.config.mjs");
  return vm.runInNewContext(match[1]) as RemotePattern[];
}

describe("next.config.mjs image remotePatterns parity", () => {
  it("contains exactly the mediaHost Supabase origin and event-images pathname prefix", () => {
    const patterns = parseRemotePatterns();
    const supabasePattern = patterns.find(
      (pattern) => pattern.hostname === new URL(SUPABASE_IMAGE_ORIGIN).hostname,
    );

    expect(supabasePattern).toBeDefined();
    expect(supabasePattern?.protocol).toBe("https");
    expect(supabasePattern?.pathname).toBe(`${SUPABASE_IMAGE_PATH_PREFIX}**`);
  });

  it("keeps the Firebase image host remote pattern", () => {
    const patterns = parseRemotePatterns();
    const firebasePattern = patterns.find((pattern) => pattern.hostname === FIREBASE_IMAGE_HOST);

    expect(firebasePattern).toBeDefined();
    expect(firebasePattern?.protocol).toBe("https");
  });
});
