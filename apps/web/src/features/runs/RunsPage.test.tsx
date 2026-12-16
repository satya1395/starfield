import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { type RunsFilters, RunsPage } from "./RunsPage";

function renderRuns(filters: Partial<RunsFilters> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  const all: RunsFilters = {
    status: "all",
    job: "all",
    trigger: "all",
    range: "7d",
    q: "",
    page: 1,
    ...filters,
  };
  const route = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project/runs",
    component: () => (
      <RunsPage
        workspace="acme-data"
        project="acme-analytics"
        env="prod"
        filters={all}
        onFilters={() => {}}
      />
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: ["/w/acme-data/p/acme-analytics/runs"] }),
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("RunsPage", () => {
  it("lists production runs with the summary strip", async () => {
    renderRuns();
    expect(await screen.findByRole("heading", { name: "Runs" })).toBeInTheDocument();
    expect(screen.getByText("#4812")).toBeInTheDocument();
    expect(screen.getByText("Runs per day")).toBeInTheDocument();
    expect(screen.getByText(/total ·/)).toBeInTheDocument();
    expect(screen.getByText("Success rate")).toBeInTheDocument();
    expect(screen.getByText("Median duration")).toBeInTheDocument();
  });

  it("applies the status filter from the URL", async () => {
    renderRuns({ status: "failed" });
    expect(await screen.findByText("#4812")).toBeInTheDocument();
    expect(screen.queryByText("#4811")).not.toBeInTheDocument();
  });

  it("cancels a running run from the row", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderRuns();
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    const before = screen.getAllByText("Cancelled").length;
    await user.click(cancel);
    await waitFor(() => expect(screen.getAllByText("Cancelled").length).toBe(before + 1), {
      timeout: 4000,
    });
  });
});
