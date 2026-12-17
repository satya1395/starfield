import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Alert, CodeBlock, History } from "./composites";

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

describe("CodeBlock", () => {
  it("cuts text past maxLines until asked for the rest, and copies all of it", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    const text = "one\ntwo\nthree";
    render(
      <CodeBlock maxLines={2} copyText={text}>
        {text}
      </CodeBlock>,
    );
    expect(screen.queryByText(/three/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith(text);
    await user.click(screen.getByRole("button", { name: "Show all 3 lines" }));
    expect(screen.getByText(/three/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Show all/ })).not.toBeInTheDocument();
  });

  it("leaves text within maxLines whole", () => {
    render(<CodeBlock maxLines={2}>{"one\ntwo"}</CodeBlock>);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("Alert", () => {
  it("announces a problem, and not what is simply so", () => {
    render(
      <>
        <Alert tone="warn">Old data</Alert>
        <Alert tone="neutral">No run yet</Alert>
      </>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Old data");
    expect(screen.getByRole("note")).toHaveTextContent("No run yet");
  });
});
