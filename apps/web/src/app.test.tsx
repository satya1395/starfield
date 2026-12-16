import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "./mocks/server";
import { routeTree } from "./routeTree.gen";

/**
 * Links between screens, on the real route tree: a link is only right if the screen it opens
 * understands it, which a test of either screen alone cannot show.
 */
const PROJECT = "/w/acme-data/p/acme-analytics";

function open(url: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, user: userEvent.setup({ delay: null, pointerEventsCheck: 0 }) };
}

/** Every request the API got for one path, as its search fields. */
function watch(path: string) {
  const seen: URLSearchParams[] = [];
  server.events.on("request:start", ({ request }) => {
    const url = new URL(request.url);
    if (url.pathname.endsWith(path)) seen.push(url.searchParams);
  });
  return seen;
}

describe("links between screens", () => {
  it("filters runs by the merge trigger", async () => {
    const asked = watch("/runs");
    open(`${PROJECT}/runs?trigger=merge`);
    await screen.findByLabelText("Filter runs");
    expect(asked.map((s) => s.get("trigger"))).toContain("merge");
  });

  it.each([
    ["not_null_orders_customer_id", "tests"],
    ["stripe.payments", "sources"],
  ])("opens the palette result %s on its list", async (name, section) => {
    const { router, user } = open(PROJECT);
    await screen.findByRole("heading", { name: "acme-analytics" });
    await user.keyboard("{Meta>}k{/Meta}");
    await user.type(await screen.findByRole("combobox"), name);
    await user.click(await screen.findByRole("option", { name: new RegExp(`^${name}`) }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`${PROJECT}/${section}`));
    expect(router.state.location.search).toEqual({ q: name });
    expect(await screen.findByDisplayValue(name)).toBeInTheDocument();
  });

  it("starts each source's thresholds empty", async () => {
    const { user } = open(`${PROJECT}/sources`);
    const edit = async (source: string) => {
      await user.click(await screen.findByText(source));
      await user.click(await screen.findByRole("button", { name: "Edit thresholds" }));
      return screen.findByRole("dialog");
    };
    const first = await edit("stripe.payments");
    await user.type(within(first).getByLabelText("Warn after"), "9h");
    await user.click(within(first).getByRole("button", { name: "Cancel" }));
    await user.click(await screen.findByText("stripe.payments"));
    const second = await edit("stripe.refunds");
    expect(within(second).getByLabelText("Warn after")).toHaveValue("");
  });

  it("opens governance by the project's slug", async () => {
    const asked = watch("/projects/acme-analytics/governance");
    open("/w/acme-data/projects?governance=p_analytics");
    await waitFor(() => expect(asked).toHaveLength(1));
  });

  it("deletes a project and leaves it", async () => {
    const sent: unknown[] = [];
    server.use(
      http.post(
        "/api/workspaces/:workspace/projects/:project/settings/actions",
        async ({ params, request }) => {
          sent.push([params.project, await request.json()]);
          return HttpResponse.json({ ok: true });
        },
      ),
    );
    const { router, user } = open(`${PROJECT}/settings?tab=danger`);
    await user.click(await screen.findByRole("button", { name: "Delete project…" }));
    await user.type(screen.getByLabelText("Confirm project name"), "acme-analytics");
    await user.click(screen.getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/w/acme-data/projects"));
    expect(sent).toEqual([["acme-analytics", { action: "delete" }]]);
  });

  it("keeps somebody on the page when the API refuses the delete", async () => {
    server.use(
      http.post("/api/workspaces/:workspace/projects/:project/settings/actions", () =>
        HttpResponse.json({ message: "The sample project cannot be deleted" }, { status: 400 }),
      ),
    );
    const { router, user } = open(`${PROJECT}/settings?tab=danger`);
    await user.click(await screen.findByRole("button", { name: "Delete project…" }));
    await user.type(screen.getByLabelText("Confirm project name"), "acme-analytics");
    await user.click(screen.getByRole("button", { name: "Delete permanently" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Delete permanently" })).toBeEnabled(),
    );
    expect(router.state.location.pathname).toBe(`${PROJECT}/settings`);
  });
});
