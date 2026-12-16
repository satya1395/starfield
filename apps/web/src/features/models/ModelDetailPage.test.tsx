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
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { ModelDetailPage, type ModelTab } from "./ModelDetailPage";

/** The route owns `?tab=`; here a little state stands in for it. */
function Harness({ model, initialTab }: { model: string; initialTab: ModelTab }) {
  const [tab, setTab] = useState<ModelTab>(initialTab);
  return (
    <ModelDetailPage
      workspace="acme-data"
      project="acme-analytics"
      model={model}
      env="prod"
      tab={tab}
      onTab={setTab}
    />
  );
}

function renderModel(model: string, initialTab: ModelTab = "columns") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  const detail = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project/models/$model",
    component: () => <Harness model={model} initialTab={initialTab} />,
  });
  const lineage = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project/lineage",
    component: () => <div data-testid="lineage" />,
  });
  const router = createRouter({
    routeTree: root.addChildren([detail, lineage]),
    history: createMemoryHistory({
      initialEntries: [`/w/acme-data/p/acme-analytics/models/${model}`],
    }),
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe("ModelDetailPage", () => {
  it("leads with the decision: last build, rows, tests and the first warning", async () => {
    renderModel("orders");
    expect(await screen.findByRole("heading", { name: "orders" })).toBeInTheDocument();
    expect(screen.getByText("tag: nightly")).toBeInTheDocument();
    expect(
      screen.getByText(/Built 2h ago in 3.1s · 99 rows · 4 of 5 tests pass/),
    ).toBeInTheDocument();
    expect(screen.getByText(/relationships_orders_customer_id found 9 rows/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View run #4840" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Failing rows" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open in GitHub/ })).toHaveAttribute(
      "href",
      "https://github.com/acme/analytics/blob/main/models/marts/orders.sql",
    );
    expect(screen.getByText("Warning since Sat 06:00.")).toBeInTheDocument();
  });

  it("shows columns with their tests and a suggestion for the bare ones", async () => {
    renderModel("orders");
    expect(await screen.findByText("relationships → customers")).toBeInTheDocument();
    expect(screen.getByText(/1 column has no test/)).toBeInTheDocument();
    expect(screen.getByText("not_null(order_date)")).toBeInTheDocument();
  });

  it("loads the Runs and SQL tabs on demand", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderModel("orders", "runs");
    expect(await screen.findByText("#4840")).toBeInTheDocument();
    expect(screen.getByText("#4839")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /SQL/ }));
    expect(await screen.findByText("select * from {{ ref('stg_orders') }}")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "compiled" }));
    expect(screen.getByText('select * from "analytics"."prod"."stg_orders"')).toBeInTheDocument();
  });

  it("links back to Lineage with the node selected", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    const router = renderModel("stg_payments");
    await user.click(await screen.findByRole("link", { name: /Lineage/ }));
    expect(await screen.findByTestId("lineage")).toBeInTheDocument();
    expect(router.state.location.search).toMatchObject({ model: "stg_payments" });
  });
});
