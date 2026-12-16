import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { History } from "./composites";

describe("History", () => {
  it("renders one bar per character and labels the run count, ignoring blanks", () => {
    render(<History history="ggwf.." />);
    const strip = screen.getByLabelText("4 runs");
    expect(strip.children).toHaveLength(6);
  });

  it("renders an unknown character as a neutral bar (only literal dots are excluded from the count)", () => {
    render(<History history="gx" />);
    // "g" -> ok, "x" -> falls back to neutral colour but is not a "." so it still counts.
    const strip = screen.getByLabelText("2 runs");
    expect(strip.children).toHaveLength(2);
  });

  it("accepts an extra className on the strip", () => {
    render(<History history="g" className="ring-1" />);
    expect(screen.getByLabelText("1 runs")).toHaveClass("ring-1");
  });
});
