import type { EnvironmentSummary, JobDetail } from "@starfield/contracts";
import { Drawer } from "@starfield/ui";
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
import { JobForm } from "./JobForm";

const environments: EnvironmentSummary[] = [
  {
    id: "env_prod",
    slug: "prod",
    name: "Production",
    kind: "production",
    connection: "snowflake-prod",
    schema: "ANALYTICS",
    lastRunAt: null,
    threads: 8,
  },
  {
    id: "env_ci",
    slug: "ci",
    name: "CI",
    kind: "ci",
    connection: "snowflake-dev",
    schema: "pr_{number}",
    lastRunAt: null,
    threads: 8,
  },
  {
    id: "env_upgrade",
    slug: "upgrade",
    name: "Upgrade",
    kind: "custom",
    connection: "snowflake-dev",
    schema: "ANALYTICS_UPGRADE",
    lastRunAt: null,
    threads: 8,
  },
];

function renderForm(onSaved: (saved: JobDetail) => void = () => {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project/jobs",
    component: () => (
      <Drawer open>
        <JobForm
          workspace="acme-data"
          project="acme-analytics"
          env="prod"
          environments={environments}
          job={null}
          existingNames={[]}
          onClose={() => {}}
          onSaved={onSaved}
        />
      </Drawer>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: ["/w/acme-data/p/acme-analytics/jobs"] }),
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("JobForm", () => {
  it("shows the dbt version row defaulting to follow the project", async () => {
    renderForm();
    expect(await screen.findByText("dbt version")).toBeInTheDocument();
    const followChip = screen.getByRole("button", { name: /Follow the project/ });
    expect(followChip).toHaveAttribute("aria-pressed", "true");
  });

  it("puts a selected line into the submitted input", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    let saved: JobDetail | undefined;
    renderForm((j) => {
      saved = j;
    });
    await screen.findByText("dbt version");
    await user.click(screen.getByRole("button", { name: /^1\.11/ }));
    expect(screen.getByRole("button", { name: /^1\.11/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Follow the project/ })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await user.type(screen.getByPlaceholderText("e.g. nightly_marts"), "probe_job");
    // Point at the Upgrade environment, which does not contribute to lineage (CI is only for
    // pull-request jobs).
    await user.click(screen.getByRole("button", { name: "Upgrade" }));
    await user.click(screen.getByRole("button", { name: "Create job" }));
    await waitFor(() => expect(saved?.dbtVersion).toBe("1.11"));
    // Nobody is notified until a channel of this workspace is picked.
    expect(saved?.notifyChannelIds).toEqual([]);
  });

  it("disables the row and clears the override when the trigger switches to Pull request", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderForm();
    await screen.findByText("dbt version");
    await user.click(screen.getByRole("button", { name: /^1\.11/ }));
    expect(screen.getByRole("button", { name: /^1\.11/ })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Pull request" }));
    expect(
      await screen.findByText("Pull-request jobs build on the project's line."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^1\.11/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Follow the project/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});

describe("JobForm environment lock", () => {
  it("offers only CI to a pull-request job, and never CI to the others", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderForm();
    await screen.findByText("dbt version");
    expect(screen.getByRole("button", { name: "CI · per pull request" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Production" })).not.toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Pull request" }));
    expect(screen.getByRole("button", { name: "CI · per pull request" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Production" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Upgrade" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "On merge to main" }));
    expect(screen.getByRole("button", { name: "Production" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "CI · per pull request" })).toBeDisabled();
  });
});
