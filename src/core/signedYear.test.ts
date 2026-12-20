import { describe, expect, it } from "vitest";
import { formatSignedYear } from "./signedYear";

describe("formatSignedYear", () => {
  it("formats single signed years with an ASCII hyphen-minus", () => {
    expect(formatSignedYear(-345)).toBe("-345");
    expect(formatSignedYear(1066)).toBe("1066");
    expect(formatSignedYear(0)).toBe("0");
  });

  it("formats negative ranges from the earlier year to the later year", () => {
    expect(formatSignedYear(-500, -401)).toBe("-500 to -401");
    expect(formatSignedYear(-349, -340)).toBe("-349 to -340");
    expect(formatSignedYear(-340, -349)).toBe("-349 to -340");
  });
});
