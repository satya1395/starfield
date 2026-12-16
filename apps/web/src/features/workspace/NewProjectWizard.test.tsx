import * as fx from "@starfield/fixtures";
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
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "@/mocks/server";
import { NewProjectWizard } from "./NewProjectWizard";

/** Renders the wizard inside a router carrying the destinations its buttons navigate to. */
function renderWizard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  const here = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <NewProjectWizard workspace="acme-data" />,
  });
  const section = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/$section",
    component: () => <div data-testid="section" />,
  });
  const router = createRouter({
    routeTree: root.addChildren([here, section]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const getStarted = (over: Partial<ReturnType<typeof fx.getStarted>>) =>
  server.use(
    http.get("/api/workspaces/:workspace/get-started", () =>
      HttpResponse.json({ ...fx.getStarted(), ...over }),
    ),
  );

describe("New project wizard · step 1 repository", () => {
  it("shows the Connect GitHub panel and no search box when there is no installation", async () => {
    getStarted({
      github: { ...fx.getStarted().github, installed: false, installation: null },
    });
    renderWizard();
    expect(
      await screen.findByText("Connect GitHub to list your dbt repositories"),
    ).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Filter repositories")).not.toBeInTheDocument();
  });

  it("lists only repositories matching a live search", async () => {
    renderWizard();
    const search = await screen.findByPlaceholderText("Filter repositories");
    expect(await screen.findByText("acme/analytics")).toBeInTheDocument();
    expect(screen.getByText("acme/finance-models")).toBeInTheDocument();

    await userEvent.type(search, "fin");
    await waitFor(() => expect(screen.queryByText("acme/analytics")).not.toBeInTheDocument());
    expect(screen.getByText("acme/finance-models")).toBeInTheDocument();
  });

  it("picking a repository with dbt in /dbt/ finds it, adopts the subdirectory and enables Continue", async () => {
    renderWizard();
    await userEvent.click(await screen.findByText("acme/finance-models"));

    expect(await screen.findByText("Found dbt_project.yml")).toBeInTheDocument();
    // The probe re-runs once the field adopts "/dbt/", so wait for it to settle before reading it.
    expect(
      await screen.findByText("Found dbt_project.yml in /dbt/.", {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText(/subdirectory/i)).toHaveValue("/dbt/"));

    const name = screen.getByPlaceholderText("e.g. people-analytics");
    await waitFor(() => expect(name).toHaveValue("finance-models"));

    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
  });

  it("picking a repository with no dbt project shows not found and keeps Continue disabled", async () => {
    renderWizard();
    await userEvent.click(await screen.findByText("acme/marketing-site"));

    expect(await screen.findByText("No dbt_project.yml found")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });
});
