import * as fx from "@starfield/fixtures";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { type MetricsFilter, MetricsPage } from "./MetricsPage";

function renderMetrics(start: { status?: MetricsFilter; metric?: string; env?: string } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  function Screen() {
    const [status, setStatus] = useState<MetricsFilter>(start.status ?? "all");
    const [metric, setMetric] = useState<string | null>(start.metric ?? null);
    return (
      <MetricsPage
        workspace="acme-data"
        project="acme-analytics"
        env={start.env ?? "prod"}
        status={status}
        q=""
        metric={metric}
        onSearch={(p) => {
          if (p.status) setStatus(p.status);
          if ("metric" in p) setMetric(p.metric ?? null);
        }}
      />
    );
  }
  const route = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project/metrics",
    component: Screen,
  });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: ["/w/acme-data/p/acme-analytics/metrics"] }),
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("MetricsPage", () => {
  beforeEach(() => fx.resetAgents());
  it("lists every metric, worst first, with what is wrong now", async () => {
    renderMetrics();
    expect(await screen.findByRole("heading", { name: "Metrics" })).toBeInTheDocument();
    expect(screen.getByText("6 metrics on 2 models · Production")).toBeInTheDocument();
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((r) => within(r).getAllByRole("cell")[0]?.textContent)).toEqual([
      expect.stringContaining("new_customers"),
      expect.stringContaining("net_sales"),
      expect.stringContaining("gross_sales"),
      expect.stringContaining("average_order"),
      expect.stringContaining("orders_placed"),
      expect.stringContaining("returned_sales"),
    ]);
    expect(screen.getAllByText("customers does not compile.").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Last 14 runs · 4 not healthy")).toBeInTheDocument();
  });

  it("filters to test problems: failed tests and warnings together", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderMetrics();
    await screen.findByRole("heading", { name: "Metrics" });
    await user.click(screen.getByRole("radio", { name: /Test problems/ }));
    const names = screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => within(r).getAllByRole("cell")[0]?.textContent ?? "");
    expect(names).toHaveLength(2);
    expect(names[0]).toContain("gross_sales");
    expect(names[1]).toContain("average_order");
  });

  it("opens a metric's panel with how far it can be trusted and where it comes from", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderMetrics();
    await user.click(await screen.findByText("net_sales"));
    const panel = await screen.findByRole("dialog", { name: "Net sales" });
    expect(await within(panel).findByText(/^Right up to .*\(run #4808\)\.$/)).toBeInTheDocument();
    expect(within(panel).getByText(/stopped before it got here/)).toBeInTheDocument();
    expect(
      within(panel).getByText("not_null_stg_orders_customer_id failed on 214 rows"),
    ).toBeInTheDocument();
    expect(within(panel).getByText(/^loaded 12 minutes ago$/)).toBeInTheDocument();
    expect(within(panel).getByText("gross_sales - returned_sales")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Open run #4812" })).toBeInTheDocument();
  });

  it("says when another environment has never built the metrics", async () => {
    renderMetrics({ env: "staging", status: "broken" });
    expect(await screen.findByText("6 metrics on 2 models · Staging")).toBeInTheDocument();
    expect(screen.getByText("No run in Staging yet")).toBeInTheDocument();
    expect(screen.getAllByText("No runs").length).toBe(6);
  });

  it("shows nothing built in the panel of an environment that never ran", async () => {
    renderMetrics({ env: "staging", metric: "gross_sales" });
    const panel = await screen.findByRole("dialog", { name: "Gross sales" });
    expect(
      await within(panel).findByText("orders has never built successfully in Staging."),
    ).toBeInTheDocument();
    expect(within(panel).getByText("no freshness check yet")).toBeInTheDocument();
    expect(within(panel).getAllByText("not built in this environment yet")).toHaveLength(3);
    expect(within(panel).queryByText(/tests pass/)).not.toBeInTheDocument();
  });

  it("shows how often agents asked for each metric, and which are held back", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderMetrics();
    await screen.findByRole("heading", { name: "Metrics" });
    const row = (name: string) =>
      screen.getAllByRole("row").find((r) => r.textContent?.includes(name)) as HTMLElement;
    // new_customers is Broken here, and the default rule holds Broken back.
    expect(within(row("new_customers")).getByText("Held back")).toBeInTheDocument();
    expect(within(row("gross_sales")).getByText("2 agents")).toBeInTheDocument();
    expect(within(row("returned_sales")).getByText("—")).toBeInTheDocument();

    await user.click(screen.getByText("gross_sales"));
    const panel = await screen.findByRole("dialog", { name: "Gross sales" });
    expect(
      await within(panel).findByText(/^Asked \d+ times in the last 7 days\.$/),
    ).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Claude Code" })).toBeInTheDocument();
  });
});
