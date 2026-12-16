import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { type ProjectNav, useProjectNav } from "./useProjectNav";

async function navAt(url: string) {
  let go: ProjectNav = () => {};
  const root = createRootRoute({
    component: () => {
      go = useProjectNav("acme", "shop");
      return <p>ready</p>;
    },
  });
  const paths = ["/w/$workspace/p/$project", "/w/$workspace/p/$project/$"];
  const router = createRouter({
    routeTree: root.addChildren(
      paths.map((path) => createRoute({ getParentRoute: () => root, path })),
    ),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  render(<RouterProvider router={router} />);
  await screen.findByText("ready");
  return async (...args: Parameters<ProjectNav>) => {
    const before = router.state.location.href;
    go(...args);
    await waitFor(() => expect(router.state.location.href).not.toBe(before));
    return router.state.location.href;
  };
}

describe("useProjectNav", () => {
  it("passes a screen its search fields and keeps the environment", async () => {
    const go = await navAt("/w/acme/p/shop?env=staging");
    expect(await go("tests", { search: { tab: "coverage" } })).toBe(
      "/w/acme/p/shop/tests?tab=coverage&env=staging",
    );
  });

  it("drops the environment when the project changes", async () => {
    const go = await navAt("/w/acme/p/shop/runs?env=staging");
    expect(await go("", { project: "finance" })).toBe("/w/acme/p/finance");
  });

  it("opens another project in the environment it is given", async () => {
    const go = await navAt("/w/acme/p/shop?env=staging");
    expect(await go("", { project: "finance", env: "dev" })).toBe("/w/acme/p/finance?env=dev");
  });
});
