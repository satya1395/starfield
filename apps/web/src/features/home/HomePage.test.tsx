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
import { describe, expect, it } from "vitest";
import { HomePage } from "./HomePage";

/** Renders HomePage inside a minimal router so navigation hooks work. */
function renderHome(env = "prod") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  const home = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project",
    component: () => <HomePage workspace="acme-data" project="acme-analytics" env={env} />,
  });
  const splat = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project/runs/$runId",
    component: () => <div data-testid="section" />,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, splat]),
    history: createMemoryHistory({ initialEntries: ["/w/acme-data/p/acme-analytics"] }),
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe("HomePage", () => {
  it("renders the production read model", async () => {
    renderHome();
    expect(await screen.findByRole("heading", { name: "acme-analytics" })).toBeInTheDocument();
    expect(screen.getByText("2 tests failing since run #4812")).toBeInTheDocument();
    expect(screen.getByText("Last run")).toBeInTheDocument();
    expect(screen.getAllByText("daily_build").length).toBeGreaterThan(0);
    // The glance tiles name their source.
    expect(screen.getByText("Data tests")).toBeInTheDocument();
    expect(
      screen.getByText("Production · latest result of each test, any job"),
    ).toBeInTheDocument();
    expect(screen.getByText("Source freshness")).toBeInTheDocument();
    expect(screen.getByText("Run duration")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit project" })).toBeInTheDocument();
  });

  it("filters recent runs by kind and navigates to a run", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    const router = renderHome();
    await screen.findByRole("heading", { name: "acme-analytics" });
    await user.click(screen.getByRole("radio", { name: "CI" }));
    // Two tables on Home now (runs, failing tests); the runs table is the first.
    const recent = within(screen.getAllByRole("table")[0] as HTMLElement);
    expect(recent.getByText(/PR #312/)).toBeInTheDocument();
    expect(recent.queryByText("hourly_freshness")).not.toBeInTheDocument();
    await user.click(recent.getByText(/PR #312/));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/w/acme-data/p/acme-analytics/runs/run_4810"),
    );
  });

  it("shows an empty attention strip on staging", async () => {
    renderHome("staging");
    expect(await screen.findByRole("heading", { name: "acme-analytics" })).toBeInTheDocument();
    // The card stays and says so.
    expect(
      screen.getByText("Nothing needs your attention. Last check just now."),
    ).toBeInTheDocument();
    expect(screen.getByText(/Staging ·/)).toBeInTheDocument();
    expect(screen.getByText(/synced 2 min ago/)).toBeInTheDocument();
    expect(screen.getByText("dbt 1.9.11")).toBeInTheDocument();
    // The glance tiles are Production facts; other environments say so.
    expect(screen.getAllByText("Production only").length).toBe(3);
  });
});
