import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { Dialog, DialogContent, DialogTrigger } from "./dialog";
import { SegmentedControl } from "./segmented";
import { SwitchRow } from "./switch";

describe("SegmentedControl", () => {
  it("is a radiogroup navigable with arrow keys", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    function Demo() {
      const [v, setV] = useState<"a" | "b" | "c">("a");
      return (
        <SegmentedControl
          aria-label="Filter"
          value={v}
          onValueChange={setV}
          options={[
            { value: "a", label: "All" },
            { value: "b", label: "Failed" },
            { value: "c", label: "CI" },
          ]}
        />
      );
    }
    render(<Demo />);
    const all = screen.getByRole("radio", { name: "All" });
    expect(all).toHaveAttribute("aria-checked", "true");
    all.focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Failed" })).toHaveAttribute("aria-checked", "true");
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "CI" })).toHaveAttribute("aria-checked", "true");
  });
});

describe("SwitchRow", () => {
  it("toggles from its label", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    function Demo() {
      const [on, setOn] = useState(false);
      return <SwitchRow label="Notify on failure" checked={on} onCheckedChange={setOn} />;
    }
    render(<Demo />);
    const sw = screen.getByRole("switch", { name: "Notify on failure" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    await user.click(screen.getByText("Notify on failure"));
    expect(sw).toHaveAttribute("aria-checked", "true");
  });
});

describe("Dialog", () => {
  it("opens with a title and closes with Escape", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    render(
      <Dialog>
        <DialogTrigger>Open</DialogTrigger>
        <DialogContent title="Compiled SQL" subtitle="target/compiled/…">
          <pre>select 1</pre>
        </DialogContent>
      </Dialog>,
    );
    await user.click(screen.getByText("Open"));
    expect(screen.getByRole("dialog", { name: "Compiled SQL" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
