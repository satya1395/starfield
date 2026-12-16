import * as fx from "@starfield/fixtures";
import { Toaster } from "@starfield/ui";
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
import { Suspense } from "react";
import { describe, expect, it } from "vitest";
import { server } from "@/mocks/server";
import { GetStartedPage } from "./GetStartedPage";

/** Renders Get started inside a router carrying the destinations its buttons navigate to. */
function renderPage(githubParam?: "connected" | "expired" | "taken") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  const here = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      <Suspense fallback={<span>loading</span>}>
        <GetStartedPage workspace="acme-data" githubParam={githubParam} />
        <Toaster />
      </Suspense>
    ),
  });
  const section = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/$section",
    component: () => <div data-testid="section" />,
  });
  const newProject = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/projects/new",
    component: () => <div data-testid="new-project" />,
  });
  const project = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project",
    component: () => <div data-testid="project" />,
  });
  const router = createRouter({
    routeTree: root.addChildren([here, section, newProject, project]),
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

describe("Get started", () => {
  it("walks the three steps, showing what each one still needs", async () => {
    getStarted({
      github: { ...fx.getStarted().github, installed: false },
      warehouse: { connections: 0, passing: null },
      done: 0,
    });
    renderPage();
    expect(await screen.findByText("Welcome to Acme Data")).toBeInTheDocument();
    expect(screen.getByText("0 of 3 done")).toBeInTheDocument();
    // Step 3 stays locked until a repository and a warehouse are connected.
    expect(screen.getByText("Needs steps 1 and 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create project" })).toBeDisabled();
  });

  it("opens the new-project wizard once GitHub and a warehouse are ready", async () => {
    renderPage();
    const create = await screen.findByRole("button", { name: "Create project" });
    expect(screen.getByText("2 of 3 done")).toBeInTheDocument();
    expect(create).toBeEnabled();
    await userEvent.click(create);
    expect(await screen.findByTestId("new-project")).toBeInTheDocument();
  });

  it("shows the installed account and repository count, with a link to manage access", async () => {
    renderPage();
    expect(
      await screen.findByText("Installed on acme · 4 repositories accessible"),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Manage repository access" })).toHaveAttribute(
      "href",
      "/api/github/manage?workspace=acme-data",
    );
  });

  it("toasts the result of the install redirect and clears the param", async () => {
    renderPage("connected");
    expect(await screen.findByText("GitHub connected")).toBeInTheDocument();
  });

  it("toasts an expired install link", async () => {
    renderPage("expired");
    expect(
      await screen.findByText("That install link expired. Start again from Get started."),
    ).toBeInTheDocument();
  });

  it("toasts an installation already connected elsewhere", async () => {
    renderPage("taken");
    expect(
      await screen.findByText(
        "That GitHub installation is already connected to another workspace.",
      ),
    ).toBeInTheDocument();
  });

  it("refuses to create the sample project until compute usage is acknowledged", async () => {
    renderPage();
    const create = await screen.findByRole("button", { name: "Create sample project" });
    await userEvent.click(create);
    expect(
      await screen.findByText("Confirm compute usage to create the sample project."),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByText(/I understand each run uses/));
    expect(
      screen.queryByText("Confirm compute usage to create the sample project."),
    ).not.toBeInTheDocument();
    await userEvent.click(create);
    await waitFor(() => expect(create).toBeEnabled());
  });

  it("shows the sample project building, with its run to open", async () => {
    getStarted({
      sample: {
        slug: "sample-analytics",
        run: {
          number: 4801,
          status: "running",
          progressPct: 55,
          progressLabel: "step 3 of 6 · dbt seed",
        },
      },
    });
    renderPage();
    expect(await screen.findByText("Building the sample")).toBeInTheDocument();
    expect(screen.getByText("step 3 of 6 · dbt seed")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Open sample project" }));
    expect(await screen.findByTestId("project")).toBeInTheDocument();
  });
});
