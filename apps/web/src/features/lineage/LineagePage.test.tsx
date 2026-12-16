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
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { server } from "@/mocks/server";
import { type LineageColour, LineagePage, type LineageScope } from "./LineagePage";

type Search = { model?: string; scope?: LineageScope; colour?: LineageColour };

/** The route owns `?model=&scope=&colour=`; here a little state stands in for it. */
function Harness({ initial }: { initial: Search }) {
  const [state, setState] = useState<Search>(initial);
  return (
    <LineagePage
      workspace="acme-data"
      project="acme-analytics"
      env="prod"
      selected={state.model ?? null}
      scope={state.scope ?? "all"}
      colour={state.colour ?? "result"}
      onSearch={(patch) =>
        setState((prev) => ({
          ...prev,
          ...(patch.model !== undefined ? { model: patch.model ?? undefined } : {}),
          ...(patch.scope ? { scope: patch.scope } : {}),
          ...(patch.colour ? { colour: patch.colour } : {}),
        }))
      }
    />
  );
}

/** Renders Lineage inside a minimal router so navigation to Model detail can be asserted. */
function renderLineage(initial: Search) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  const lineage = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project/lineage",
    component: () => <Harness initial={initial} />,
  });
  const model = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project/models/$model",
    component: () => <div data-testid="model-detail" />,
  });
  const router = createRouter({
    routeTree: root.addChildren([lineage, model]),
    history: createMemoryHistory({ initialEntries: ["/w/acme-data/p/acme-analytics/lineage"] }),
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe("LineagePage", () => {
  it("draws the graph by layer with the run it was built by", async () => {
    renderLineage({});
    expect(await screen.findByRole("heading", { name: "Lineage" })).toBeInTheDocument();
    expect(
      screen.getByText(/8 nodes · 5 models · 3 seeds · as built by #4840/),
    ).toBeInTheDocument();
    expect(screen.getByText("Seeds · 3")).toBeInTheDocument();
    expect(screen.getByText("Staging · 3")).toBeInTheDocument();
    expect(screen.getByText("Marts · 2")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /orders table · 99 rows 4 ✓ 1 !/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("Nothing selected")).toBeInTheDocument();
  });

  it("lands a ?model= deep link selected, with its facts and neighbours", async () => {
    renderLineage({ model: "orders" });
    const node = await screen.findByRole("button", { name: /^orders table/ });
    expect(node).toHaveAttribute("aria-pressed", "true");
    const panel = (await screen.findByRole("button", { name: "Open model" })).closest("aside");
    if (!panel) throw new Error("panel missing");
    expect(within(panel).getByText(/Built 2h ago/)).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: /stg_orders/ })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: /\+orders\+/ })).toBeInTheDocument();
  });

  it("selects a node on click and fills the side panel", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderLineage({});
    await user.click(await screen.findByRole("button", { name: /^stg_payments view/ }));
    expect(await screen.findByRole("button", { name: /\+stg_payments\+/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^stg_payments view/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("dims nodes outside +model", async () => {
    renderLineage({ model: "stg_customers", scope: "upstream" });
    const orders = await screen.findByRole("button", { name: /^orders table/ });
    expect(orders.className).toContain("opacity-40");
    expect(screen.getByRole("button", { name: /^raw_customers seed/ }).className).not.toContain(
      "opacity-40",
    );
  });

  it("opens Model detail from the panel", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    const router = renderLineage({ model: "orders" });
    await user.click(await screen.findByRole("button", { name: "Open model" }));
    expect(await screen.findByTestId("model-detail")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/w/acme-data/p/acme-analytics/models/orders");
  });

  it("says where the graph comes from when there is none", async () => {
    server.use(
      http.get("/api/workspaces/:workspace/projects/:project/lineage", () =>
        HttpResponse.json({
          nodes: [],
          edges: [],
          counts: { nodes: 0, models: 0, seeds: 0, snapshots: 0, sources: 0 },
          lastRun: null,
          environment: "prod",
        }),
      ),
    );
    renderLineage({});
    expect(await screen.findByText("No graph yet.")).toBeInTheDocument();
  });
});
