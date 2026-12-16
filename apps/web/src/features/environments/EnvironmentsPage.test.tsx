import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { EnvironmentsPage } from "./EnvironmentsPage";

function renderEnvironments() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project/environments",
    component: () => <EnvironmentsPage workspace="acme-data" project="acme-analytics" />,
  });
  const connections = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/$section",
    component: () => <div data-testid="connections" />,
  });
  const router = createRouter({
    routeTree: root.addChildren([route, connections]),
    history: createMemoryHistory({
      initialEntries: ["/w/acme-data/p/acme-analytics/environments"],
    }),
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("EnvironmentsPage", () => {
  it("shows the lineage switch, disabled for the production environment", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderEnvironments();
    expect(await screen.findByText("Production")).toBeInTheDocument();

    // Open the production row: its lineage switch is on and disabled.
    await user.click(screen.getByText("Production"));
    const switches = await screen.findAllByText("Contributes to lineage");
    expect(switches.length).toBeGreaterThan(0);
    const prodSwitch = screen.getByRole("switch", { name: /Contributes to lineage/ });
    expect(prodSwitch).toBeChecked();
    expect(prodSwitch).toBeDisabled();
  });

  it("lets a non-production environment turn lineage off", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderEnvironments();
    expect(await screen.findByText("Staging")).toBeInTheDocument();
    await user.click(screen.getByText("Staging"));
    const stagingSwitch = await screen.findByRole("switch", { name: /Contributes to lineage/ });
    expect(stagingSwitch).not.toBeDisabled();
    expect(stagingSwitch).toBeChecked();
  });

  it("shows the CI environment, which does not contribute to lineage, in the list summary", async () => {
    renderEnvironments();
    expect(await screen.findByText(/no lineage/)).toBeInTheDocument();
  });
});
