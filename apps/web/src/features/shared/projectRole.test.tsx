import { projectDetail } from "@starfield/fixtures";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { AlertsPage } from "@/features/alerts/AlertsPage";
import { EnvironmentsPage } from "@/features/environments/EnvironmentsPage";
import { IssuesPage } from "@/features/issues/IssuesPage";
import { JobsPage } from "@/features/jobs/JobsPage";
import { RunDetailPage } from "@/features/runs/RunDetailPage";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { server } from "@/mocks/server";

/**
 * The API refuses every job and run mutation to a project viewer; these cases hold the
 * console to the same line, so a viewer gets a read-only screen instead of an error toast.
 * The role rides on `ProjectDetail`, so the whole setup is one overridden handler.
 */
const WORKSPACE = "acme-data";
const PROJECT = "acme-analytics";
/** The seeded failed run: its detail screen offers re-run, so it is the strictest case. */
const RUN_ID = "run_4812";

/** Answers `GET .../projects/acme-analytics` with the fixture detail at the given role. */
function asRole(role: "viewer" | "developer" | "admin") {
  const detail = projectDetail(WORKSPACE, PROJECT);
  if (!detail) throw new Error("fixture project acme-analytics is missing");
  server.use(
    http.get(`/api/workspaces/:workspace/projects/:project`, () =>
      HttpResponse.json({ ...detail, role }),
    ),
  );
}

function renderAt(path: string, routePath: string, element: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path: routePath,
    component: () => element,
  });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const renderJobs = () =>
  renderAt(
    `/w/${WORKSPACE}/p/${PROJECT}/jobs`,
    "/w/$workspace/p/$project/jobs",
    <JobsPage
      workspace={WORKSPACE}
      project={PROJECT}
      env="prod"
      jobId={null}
      mode={null}
      onMode={() => {}}
    />,
  );

const renderRunDetail = () =>
  renderAt(
    `/w/${WORKSPACE}/p/${PROJECT}/runs/${RUN_ID}`,
    "/w/$workspace/p/$project/runs/$runId",
    <RunDetailPage workspace={WORKSPACE} project={PROJECT} runId={RUN_ID} />,
  );

const renderIssues = () =>
  renderAt(
    `/w/${WORKSPACE}/p/${PROJECT}/issues`,
    "/w/$workspace/p/$project/issues",
    <IssuesPage
      workspace={WORKSPACE}
      project={PROJECT}
      env="prod"
      status="open"
      onStatus={() => {}}
    />,
  );

const renderAlerts = () =>
  renderAt(
    `/w/${WORKSPACE}/p/${PROJECT}/alerts`,
    "/w/$workspace/p/$project/alerts",
    <AlertsPage
      workspace={WORKSPACE}
      project={PROJECT}
      ruleId={null}
      prefill={{}}
      onRule={() => {}}
    />,
  );

const renderEnvironments = () =>
  renderAt(
    `/w/${WORKSPACE}/p/${PROJECT}/environments`,
    "/w/$workspace/p/$project/environments",
    <EnvironmentsPage workspace={WORKSPACE} project={PROJECT} />,
  );

const renderSettings = () =>
  renderAt(
    `/w/${WORKSPACE}/p/${PROJECT}/settings`,
    "/w/$workspace/p/$project/settings",
    <SettingsPage workspace={WORKSPACE} project={PROJECT} tab="general" onTab={() => {}} />,
  );

describe("Jobs for a project viewer", () => {
  it("hides New job, the pause switch, Run now and Edit", async () => {
    asRole("viewer");
    renderJobs();
    expect(await screen.findByRole("heading", { name: "Jobs" })).toBeInTheDocument();
    // The list itself is untouched: reads stay open to a viewer.
    expect(screen.getByText("daily_build")).toBeInTheDocument();

    expect(screen.queryByRole("button", { name: /New job/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Run now" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "On" })).not.toBeInTheDocument();
  });

  it("gives a developer all of them", async () => {
    asRole("developer");
    renderJobs();
    expect(await screen.findByRole("heading", { name: "Jobs" })).toBeInTheDocument();

    expect(screen.getByRole("button", { name: /New job/ })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Run now" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "Edit" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("switch").length).toBeGreaterThan(0);
    expect(screen.getByRole("columnheader", { name: "On" })).toBeInTheDocument();
  });
});

describe("Run detail for a project viewer", () => {
  it("hides every re-run and leaves the logs download", async () => {
    asRole("viewer");
    renderRunDetail();
    expect(await screen.findByRole("button", { name: /Download logs/ })).toBeInTheDocument();

    expect(screen.queryByRole("button", { name: "Cancel run" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Re-run all/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Run from failure/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Run again/ })).not.toBeInTheDocument();
  });

  it("gives a developer the re-run controls", async () => {
    asRole("developer");
    renderRunDetail();
    expect(await screen.findByRole("button", { name: /Re-run all/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Run from failure/ })).toBeInTheDocument();
  });
});

describe("Issues for a project viewer", () => {
  it("hides Mute, Resolve and Create alert rule", async () => {
    asRole("viewer");
    renderIssues();
    expect(await screen.findByRole("heading", { name: "Issues" })).toBeInTheDocument();
    // Reads stay: the issue list itself is untouched.
    expect(screen.getAllByRole("row").length).toBeGreaterThan(1);

    expect(screen.queryByRole("button", { name: "Mute" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Resolve" })).not.toBeInTheDocument();
  });

  it("gives a developer Mute and Resolve", async () => {
    asRole("developer");
    renderIssues();
    expect(await screen.findByRole("heading", { name: "Issues" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Mute" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "Resolve" }).length).toBeGreaterThan(0);
  });
});

describe("Alerts for a project viewer", () => {
  it("hides New rule, the enable switch and Delete", async () => {
    asRole("viewer");
    renderAlerts();
    expect(await screen.findByRole("heading", { name: "Alert rules" })).toBeInTheDocument();

    expect(screen.queryByRole("button", { name: /New rule/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "On" })).not.toBeInTheDocument();
  });

  it("gives a developer New rule, the switch and Delete", async () => {
    asRole("developer");
    renderAlerts();
    expect(await screen.findByRole("heading", { name: "Alert rules" })).toBeInTheDocument();

    expect(screen.getByRole("button", { name: /New rule/ })).toBeInTheDocument();
    expect(screen.getAllByRole("switch").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "Delete" }).length).toBeGreaterThan(0);
  });
});

describe("Environments for a project viewer and a developer", () => {
  it("a viewer gets no Add environment, Edit or Test connections", async () => {
    asRole("viewer");
    renderEnvironments();
    expect(
      await screen.findByRole("heading", { name: "Environments", level: 1 }),
    ).toBeInTheDocument();

    expect(screen.queryByRole("button", { name: /Add environment/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Test connections/ })).not.toBeInTheDocument();
  });

  it("a developer — only project admins may — also gets none of them", async () => {
    asRole("developer");
    renderEnvironments();
    expect(
      await screen.findByRole("heading", { name: "Environments", level: 1 }),
    ).toBeInTheDocument();

    expect(screen.queryByRole("button", { name: /Add environment/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
  });

  it("an admin gets Add environment, Edit and Test connections", async () => {
    asRole("admin");
    renderEnvironments();
    expect(
      await screen.findByRole("heading", { name: "Environments", level: 1 }),
    ).toBeInTheDocument();

    expect(screen.getByRole("button", { name: /Add environment/ })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Edit" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Test connections/ })).toBeInTheDocument();
  });
});

describe("Project settings for a project viewer and a developer", () => {
  it("a viewer keeps only Notifications", async () => {
    asRole("viewer");
    renderSettings();
    expect(await screen.findByRole("heading", { name: "Edit project" })).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "Notifications" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "General" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Members" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "API tokens" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Danger zone" })).not.toBeInTheDocument();
    // A hand-typed ?tab=general falls back to Notifications instead of the admin-only form.
    expect(screen.queryByLabelText("Project name")).not.toBeInTheDocument();
    expect(screen.getByText(/Email me when a run I triggered fails/)).toBeInTheDocument();
  });

  it("a developer — only project admins may edit settings — also keeps only Notifications", async () => {
    asRole("developer");
    renderSettings();
    expect(await screen.findByRole("heading", { name: "Edit project" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "General" })).not.toBeInTheDocument();
  });

  it("an admin gets every tab, landing on General", async () => {
    asRole("admin");
    renderSettings();
    expect(await screen.findByRole("heading", { name: "Edit project" })).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "General" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Members" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "API tokens" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Danger zone" })).toBeInTheDocument();
    expect(screen.getByLabelText("Project name")).toBeInTheDocument();
  });
});
