import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EVENT_CANDIDATE_RECHECK_CONDITION } from "./runner";

describe("events-mode manual verdict protection", () => {
  it("uses an unchecked-or-verify-only recheck condition", () => {
    expect(EVENT_CANDIDATE_RECHECK_CONDITION).toBe(
      "(er.checked_at is null or (er.protocol = $1 and (er.needs_recheck is true or er.checked_at < now() - interval '30 days')))",
    );
    expect(EVENT_CANDIDATE_RECHECK_CONDITION).not.toContain("is distinct from");
  });

  it("is the condition wired into the candidate query", () => {
    const source = readFileSync(resolve(__dirname, "runner.ts"), "utf8");
    expect(source).toContain("and ${EVENT_CANDIDATE_RECHECK_CONDITION}");
    expect(source).not.toContain("er.protocol is distinct from $1");
  });
});
