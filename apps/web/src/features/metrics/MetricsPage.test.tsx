import * as fx from "@starfield/fixtures";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { server } from "@/mocks/server";
import type { MetricSqlChoice } from "./MetricSqlSection";
import { type MetricsFilter, MetricsPage } from "./MetricsPage";

function renderMetrics(start: { status?: MetricsFilter; metric?: string; env?: string } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  function Screen() {
    const [status, setStatus] = useState<MetricsFilter>(start.status ?? "all");
    const [metric, setMetric] = useState<string | null>(start.metric ?? null);
    const [sql, setSql] = useState<MetricSqlChoice>({ grain: "month", split: null });
    return (
      <MetricsPage
        workspace="acme-data"
        project="acme-analytics"
        env={start.env ?? "prod"}
        status={status}
        q=""
        metric={metric}
        sql={sql}
        onSearch={(p) => {
          const { grain, split } = p;
          if (grain || split !== undefined)
            setSql((s) => ({
              grain: grain ?? s.grain,
              split: split === undefined ? s.split : split,
            }));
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

  it("shows a metric's SQL, for another period or split by a column", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderMetrics({ metric: "gross_sales" });
    const panel = await screen.findByRole("dialog", { name: "Gross sales" });
    const sql = () => panel.querySelector("pre")?.textContent ?? "";
    expect(await within(panel).findByText(/starfield has not run it\./)).toHaveTextContent(
      "Snowflake SQL, from the definitions in run #4812. starfield has not run it.",
    );
    expect(sql()).toContain("DATE_TRUNC('month', order_date) AS metric_time__month");

    await user.click(within(panel).getByRole("button", { name: "One row per Month" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "One total" }));
    await waitFor(() => expect(sql()).not.toContain("DATE_TRUNC"));

    // A split that joins a model with a problem says so, and that agents do not get this one.
    await user.click(within(panel).getByRole("button", { name: "Split by Nothing" }));
    expect((await screen.findAllByRole("menuitemradio")).map((i) => i.textContent)).toEqual([
      "Nothing",
      "first_ordercustomers",
      "statusorders",
    ]);
    await user.click(screen.getByRole("menuitemradio", { name: /first_order/ }));
    await waitFor(() => expect(sql()).toContain("analytics.marts.customers"));
    expect(within(panel).getByText(/^This split also reads/)).toHaveTextContent(
      "This split also reads customers, which is Broken: customers does not compile.",
    );
    expect(within(panel).getByText(/^Agents do not get this SQL/)).toHaveTextContent(
      "Agents do not get this SQL while customers is Broken.",
    );
  });

  it("shows the SQL of a metric that is held back from agents, and cuts a long one", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderMetrics({ metric: "new_customers" });
    const held = await screen.findByRole("dialog", { name: "New customers" });
    expect(await within(held).findByText(/^Agents do not get this SQL/)).toHaveTextContent(
      "while the metric is Broken.",
    );
    expect(held.querySelector("pre")).toHaveTextContent("COUNT(DISTINCT customer_id)");
    // Its own date is all it has, and "one row per" splits by that.
    expect(within(held).queryByText("Split by", { selector: "span" })).not.toBeInTheDocument();

    await user.keyboard("{Escape}");
    await user.click(await screen.findByText("average_order"));
    const long = await screen.findByRole("dialog", { name: "Average order" });
    const more = await within(long).findByRole("button", { name: /^Show all \d+ lines$/ });
    expect(long.querySelector("pre")?.textContent?.split("\n")).toHaveLength(12);
    await user.click(more);
    expect(long.querySelector("pre")).toHaveTextContent(/\) subq_5$/);
    expect(more).not.toBeInTheDocument();
  });

  it("says why there is no SQL, and the rest of the panel still works", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderMetrics({ env: "staging", metric: "gross_sales" });
    const panel = await screen.findByRole("dialog", { name: "Gross sales" });
    expect(await within(panel).findByText("No SQL for Staging yet")).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: /^One row per/ })).not.toBeInTheDocument();
    cleanup();

    renderMetrics({ env: "CI", metric: "gross_sales" });
    const ci = await screen.findByRole("dialog", { name: "Gross sales" });
    expect(await within(ci).findByText("No SQL in CI")).toBeInTheDocument();
    expect(within(ci).getByText(/Switch to Production or Staging/)).toBeInTheDocument();
    cleanup();

    let down = true;
    server.use(
      http.get("/api/workspaces/:workspace/projects/:project/metrics/:metric/sql", () => {
        const answer = fx.metricPanelSql("gross_sales", { env: "prod", grain: "month" });
        const missing = { reason: "unavailable", detail: "Busy.", elsewhere: [] };
        return HttpResponse.json(down ? { ...answer, sql: null, splits: [], missing } : answer);
      }),
    );
    renderMetrics({ metric: "gross_sales" });
    const busy = await screen.findByRole("dialog", { name: "Gross sales" });
    expect(
      await within(busy).findByText("starfield could not write the SQL just now"),
    ).toBeInTheDocument();
    expect(within(busy).getByText("sum(amount)")).toBeInTheDocument();
    down = false;
    await user.click(within(busy).getByRole("button", { name: "Try again" }));
    expect(await within(busy).findByText(/starfield has not run it\./)).toBeInTheDocument();
  });
});
