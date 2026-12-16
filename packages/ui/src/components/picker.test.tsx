import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Picker, type PickerItem } from "./picker";

const items: PickerItem[] = Array.from({ length: 12 }, (_, i) => ({
  id: `c${i}`,
  label: i % 2 ? `snowflake-team${i}-prod` : `bigquery-team${i}-dev`,
  meta: `account-${i}`,
  group: i % 2 ? "Snowflake" : "BigQuery",
}));

function Single() {
  const [v, setV] = useState<string | null>(null);
  return <Picker aria-label="Connection" items={items} value={v} onValueChange={setV} limit={8} />;
}

describe("Picker", () => {
  it("opens, shows a limited page with a keep-typing hint, filters, and picks with Enter", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    render(<Single />);
    await user.click(screen.getByRole("button", { name: "Connection" }));
    const list = screen.getByRole("listbox");
    expect(within(list).getAllByRole("option")).toHaveLength(8);
    expect(screen.getByText(/Showing 8 of 12/)).toBeInTheDocument();
    await user.type(screen.getByRole("textbox"), "team3");
    expect(within(list).getAllByRole("option")).toHaveLength(1);
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connection" })).toHaveTextContent(
      "snowflake-team3-prod",
    );
  });

  it("multi mode toggles membership and stays open", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    function Multi() {
      const [v, setV] = useState<string[]>([]);
      return <Picker aria-label="Channels" multiple items={items} value={v} onValueChange={setV} />;
    }
    render(<Multi />);
    await user.click(screen.getByRole("button", { name: "Channels" }));
    const options = within(screen.getByRole("listbox")).getAllByRole("option");
    await user.click(options[0] as HTMLElement);
    await user.click(options[1] as HTMLElement);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Channels" })).toHaveTextContent("2 selected");
  });

  it("renders one header per group for an alternating-group list, with no duplicate-key warning", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    const alternating: PickerItem[] = Array.from({ length: 6 }, (_, i) => ({
      id: `alt${i}`,
      label: `item-${i}`,
      group: i % 2 ? "B" : "A",
    }));
    function Alternating() {
      const [v, setV] = useState<string | null>(null);
      return <Picker aria-label="Alternating" items={alternating} value={v} onValueChange={setV} />;
    }
    render(<Alternating />);
    await user.click(screen.getByRole("button", { name: "Alternating" }));

    const list = screen.getByRole("listbox");
    const headers = within(list)
      .getAllByRole("presentation")
      .map((el) => el.textContent);
    expect(headers).toEqual(["A", "B"]);
    expect(within(list).getAllByRole("option")).toHaveLength(6);

    const duplicateKeyWarning = errorSpy.mock.calls.some((args) =>
      args.some((arg) => typeof arg === "string" && arg.includes("two children with the same key")),
    );
    expect(duplicateKeyWarning).toBe(false);
    errorSpy.mockRestore();
  });
});
