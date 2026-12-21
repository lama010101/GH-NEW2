import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { YearPicker } from "./YearPicker";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => ({
    rank_st: "st",
    rank_nd: "nd",
    rank_rd: "rd",
    rank_th: "th",
    decade_suffix: "s",
    tier_century_label: "CENTURY",
    tier_decade_label: "DECADE",
    tier_year_label: "YEAR",
  }[key] ?? key),
}));

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  Object.defineProperty(Element.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => cleanup());

function buttonWithText(text: string): HTMLElement {
  const button = screen.getAllByRole("button").find((candidate) => candidate.textContent === text);
  expect(button, `button ${text}`).toBeDefined();
  return button!;
}

describe("YearPicker signed negative ranges", () => {
  it("maps -345 to the displayed -349 to -340 decade and preserves it on selection", () => {
    const onChange = vi.fn();
    render(<YearPicker value={-345} onChange={onChange} min={-500} max={2026} />);

    expect(buttonWithText("-349 to -340").style.transform).toBe("scale(1.05)");
    expect(buttonWithText("-345").style.transform).toBe("scale(1.05)");

    fireEvent.click(buttonWithText("-349 to -340"));
    expect(onChange).toHaveBeenLastCalledWith(-345);
  });

  it("maps the boundary year -350 to the displayed -359 to -350 decade", () => {
    render(<YearPicker value={-350} onChange={vi.fn()} min={-500} max={2026} />);

    expect(buttonWithText("-359 to -350").style.transform).toBe("scale(1.05)");
    expect(buttonWithText("-350").style.transform).toBe("scale(1.05)");
  });

  it("maps the boundary year -400 to the displayed -400 to -301 century", () => {
    render(<YearPicker value={-400} onChange={vi.fn()} min={-500} max={2026} />);

    expect(buttonWithText("-400 to -301").style.transform).toBe("scale(1.05)");
    expect(buttonWithText("-409 to -400").style.transform).toBe("scale(1.05)");
    expect(buttonWithText("-400").style.transform).toBe("scale(1.05)");
  });

  it("keeps the zero-crossing negative decade inside years -9 to -1", () => {
    render(<YearPicker value={-9} onChange={vi.fn()} min={-500} max={2026} />);

    expect(buttonWithText("-9 to -1").style.transform).toBe("scale(1.05)");
    expect(buttonWithText("-9").style.transform).toBe("scale(1.05)");
  });

  it("maps -10 to the preceding -19 to -10 decade", () => {
    render(<YearPicker value={-10} onChange={vi.fn()} min={-500} max={2026} />);

    expect(buttonWithText("-19 to -10").style.transform).toBe("scale(1.05)");
    expect(buttonWithText("-10").style.transform).toBe("scale(1.05)");
  });

  it("keeps positive century, decade, and year labels unchanged", () => {
    render(<YearPicker value={1969} onChange={vi.fn()} min={-500} max={2026} />);

    expect(buttonWithText("20th").style.transform).toBe("scale(1.05)");
    expect(buttonWithText("1960s").style.transform).toBe("scale(1.05)");
    expect(buttonWithText("1969").style.transform).toBe("scale(1.05)");
  });
});
