import { describe, expect, it } from "vitest";
import { safeNextPath } from "./safeNext";

describe("safeNextPath", () => {
  it("keeps same-origin relative paths", () => {
    expect(safeNextPath("/account")).toBe("/account");
    expect(safeNextPath("/compete/123e4567-e89b-42d3-a456-426614174000?x=1")).toBe(
      "/compete/123e4567-e89b-42d3-a456-426614174000?x=1"
    );
  });

  it("falls back for missing, absolute, protocol-relative, and backslash-host values", () => {
    expect(safeNextPath(null)).toBe("/home");
    expect(safeNextPath("https://evil.example")).toBe("/home");
    expect(safeNextPath("//evil.example")).toBe("/home");
    expect(safeNextPath("/\\evil.example")).toBe("/home");
  });

  it("keeps root as a same-origin relative path", () => {
    expect(safeNextPath("/")).toBe("/");
  });
});
