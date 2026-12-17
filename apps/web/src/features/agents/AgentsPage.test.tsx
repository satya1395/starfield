import * as fx from "@starfield/fixtures";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { AgentsPage } from "./AgentsPage";

function renderAgents(start: { agent?: string; connect?: boolean; rule?: boolean } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  function Screen() {
    const [agent, setAgent] = useState<string | null>(start.agent ?? null);
    const [connect, setConnect] = useState(start.connect ?? false);
    const [rule, setRule] = useState(start.rule ?? false);
    return (
      <AgentsPage
        workspace="acme-data"
        project="acme-analytics"
        agent={agent}
        connect={connect}
        rule={rule}
        onSearch={(p) => {
          if ("rule" in p) setRule(p.rule ?? false);
          if ("agent" in p) setAgent(p.agent ?? null);
          if ("connect" in p) setConnect(p.connect ?? false);
        }}
      />
    );
  }
  const route = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project/agents",
    component: Screen,
  });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: ["/w/acme-data/p/acme-analytics/agents"] }),
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const user = () => userEvent.setup({ delay: null, pointerEventsCheck: 0 });

describe("AgentsPage", () => {
  beforeEach(() => fx.resetAgents());

  it("lists the agents and what each question was told", async () => {
    renderAgents();
    expect(await screen.findByRole("heading", { name: "Agents" })).toBeInTheDocument();
    const [agents, questions] = screen.getAllByRole("table");
    const names = within(agents as HTMLElement)
      .getAllByRole("row")
      .slice(1)
      .map((r) => within(r).getAllByRole("cell")[0]?.textContent);
    expect(names).toEqual([
      expect.stringContaining("Claude Code"),
      expect.stringContaining("Release checker"),
      expect.stringContaining("Finance notebook"),
      expect.stringContaining("Support bot"),
    ]);
    expect(screen.getByText("Waiting for its first question")).toBeInTheDocument();
    const [, first, second] = within(questions as HTMLElement).getAllByRole("row") as HTMLElement[];
    // A model tool's question says what it asked about and what it found.
    expect(first?.textContent).toContain("Lineage of gross_sales");
    expect(first?.textContent).toContain("4 upstream, 0 downstream, 1 not passing");
    expect(within(second as HTMLElement).getByText("gross_sales")).toBeInTheDocument();
    expect(within(second as HTMLElement).getByText("Old data")).toBeInTheDocument();
    expect(screen.getByText("Failing tests")).toBeInTheDocument();
    expect(screen.getByText("No such metric")).toBeInTheDocument();
    const sql = screen.getByText("SQL for").closest("tr") as HTMLElement;
    expect(within(sql).getByText("average_order")).toBeInTheDocument();
  });

  it("opens an agent with the metrics it reads and their health now", async () => {
    const u = user();
    renderAgents();
    await u.click((await screen.findAllByText("Release checker"))[0] as HTMLElement);
    const panel = await screen.findByRole("dialog", { name: "Release checker" });
    expect(await within(panel).findByText("Metrics it asks about")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "average_order" })).toBeInTheDocument();
    expect(within(panel).getByText(/connected by Uma/)).toBeInTheDocument();
    expect(within(panel).getByText("Reads metrics and runs and tests")).toBeInTheDocument();
    await u.click(within(panel).getByRole("button", { name: /Revoke/ }));
    await u.click(within(panel).getByRole("button", { name: "Revoke" }));
    expect((await screen.findAllByText("Release checker (revoked)")).length).toBeGreaterThan(0);
  });

  it("connects an agent and shows its command once, then waits for its first question", async () => {
    const u = user();
    renderAgents({ connect: true });
    const drawer = await screen.findByRole("dialog", { name: "Connect an agent" });
    await u.type(within(drawer).getByRole("textbox", { name: /Name/ }), "My laptop");
    await u.click(within(drawer).getByRole("button", { name: /Cursor/ }));
    // Metrics are always on; the others are on until unticked.
    expect(within(drawer).getByRole("checkbox", { name: /^Metrics/ })).toBeDisabled();
    await u.click(within(drawer).getByRole("checkbox", { name: /^Runs and tests/ }));
    await u.click(within(drawer).getByRole("button", { name: "Connect" }));
    expect(await screen.findByText("My laptop can connect")).toBeInTheDocument();
    const shown = screen.getByRole("dialog", { name: "Connect an agent" });
    expect(within(shown).getByText("Add this to .cursor/mcp.json")).toBeInTheDocument();
    expect(within(shown).getByText(/"Authorization": "Bearer sfp_/)).toBeInTheDocument();
    expect(within(shown).getByText("Waiting for its first question")).toBeInTheDocument();
    expect(fx.agentsPage().agents.find((a) => a.name === "My laptop")?.scopes).toEqual([
      "metrics:read",
      "models:read",
    ]);
    // Revoked before it asked: the wait stops and says so.
    fx.resetAgents();
    expect(
      await screen.findByText("This agent can no longer be found", undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it("shows what agents get for each state, and changes it", async () => {
    const u = user();
    renderAgents();
    const card = await screen.findByRole("region", { name: "When a metric is not healthy" });
    const cell = (state: string) => within(card).getByText(state).closest("li") as HTMLElement;
    expect(within(cell("Broken")).getByText("Held back")).toBeInTheDocument();
    expect(within(cell("Old data")).getByText("Sent with a warning")).toBeInTheDocument();
    // A question about a held-back metric says so.
    expect(screen.getAllByText("Held back").length).toBeGreaterThan(1);

    await u.click(within(card).getByRole("button", { name: /Change/ }));
    const drawer = await screen.findByRole("dialog", { name: "When a metric is not healthy" });
    const save = within(drawer).getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    const oldData = within(drawer).getByRole("radiogroup", {
      name: "What agents get for Old data",
    });
    await u.click(within(oldData).getByRole("radio", { name: "Hold back" }));
    expect(within(drawer).getByText(/^“starfield is holding gross_sales back/)).toBeInTheDocument();
    await u.click(save);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "When a metric is not healthy" })).toBeNull(),
    );
    const after = await screen.findByRole("region", { name: "When a metric is not healthy" });
    await waitFor(() =>
      expect(
        within(within(after).getByText("Old data").closest("li") as HTMLElement).getByText(
          "Held back",
        ),
      ).toBeInTheDocument(),
    );
  });
});
