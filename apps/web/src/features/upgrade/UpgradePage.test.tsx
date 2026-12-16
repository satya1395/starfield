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
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "@/mocks/server";
import { UpgradePage } from "./UpgradePage";

function renderUpgrade(days: 7 | 30 | 90 = 30) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project/upgrade",
    component: () => (
      <UpgradePage workspace="acme-data" project="acme-analytics" days={days} onDays={() => {}} />
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: ["/w/acme-data/p/acme-analytics/upgrade"] }),
  });
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("UpgradePage", () => {
  it("shows the rollup and six nights with the right verdict badges", async () => {
    renderUpgrade();
    expect(await screen.findByRole("heading", { name: "Upgrade report" })).toBeInTheDocument();
    expect(screen.getByText(/4 of 6 nights clean/)).toBeInTheDocument();
    const table = screen.getByRole("table");
    const rows = within(table).getAllByRole("row").slice(1); // drop the header row
    expect(rows).toHaveLength(6);
    expect(within(table).getAllByText("Clean")).toHaveLength(4);
    expect(within(table).getByText("Differs")).toBeInTheDocument();
    expect(within(table).getByText("Probe failed")).toBeInTheDocument();
  });

  it("expands the differing night to show the changed tests", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderUpgrade();
    const table = await screen.findByRole("table");
    within(table).getByText("Differs");
    const expandButtons = within(table).getAllByRole("button", { name: /Expand/ });
    // The second row (newest-first) is the differing night in the fixture.
    await user.click(expandButtons[1] as HTMLElement);
    expect(screen.getByText(/unique_dim_customers_customer_id · pass → fail/)).toBeInTheDocument();
    expect(screen.getByText(/not_null_fct_orders_order_id · fail → pass/)).toBeInTheDocument();
  });

  it("renders the empty state with a New job button when there are no probes", async () => {
    server.use(
      http.get("/api/workspaces/:workspace/projects/:project/upgrade-report", () =>
        HttpResponse.json({
          project: { slug: "empty", name: "Empty", line: "1.11", version: "1.11.15" },
          days: 30,
          probes: [],
        }),
      ),
    );
    renderUpgrade();
    expect(await screen.findByText("No upgrade probe yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New job" })).toBeInTheDocument();
  });
});
