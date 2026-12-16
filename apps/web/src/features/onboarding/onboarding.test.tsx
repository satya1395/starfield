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
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { server } from "@/mocks/server";
import { CreateWorkspaceScreen } from "./CreateWorkspaceScreen";
import { InvitationScreen } from "./InvitationScreen";
import { SignInScreen, type SignInSearch } from "./SignInScreen";

/** Renders a front-door screen inside a router with the destinations it can navigate to. */
function renderScreen(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  const here = createRoute({ getParentRoute: () => root, path: "/", component: () => node });
  const workspace = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace",
    component: () => <div data-testid="workspace" />,
  });
  const project = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project",
    component: () => <div data-testid="project" />,
  });
  const newProject = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/projects/new",
    component: () => <div data-testid="new-project" />,
  });
  const section = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/$section",
    component: () => <div data-testid="section" />,
  });
  const router = createRouter({
    routeTree: root.addChildren([here, workspace, project, newProject, section]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const invite = (over: Record<string, unknown>) =>
  server.use(
    http.get("/api/invites/:token", () =>
      HttpResponse.json({
        token: "inv_acme",
        state: "ok",
        workspace: { name: "Acme Data", slug: "acme-data" },
        inviter: { name: "Sam Lee", email: "sam@acme.com", initials: "SL" },
        sent: "2 days ago",
        expiresOn: "Sep 8",
        role: "member",
        roleDescription: "work in the projects you are given access to",
        projects: [{ slug: "acme-analytics", role: "developer" }],
        email: "uma@acme.example",
        signedInAs: "uma@acme.example",
        ...over,
      }),
    ),
  );

const signIn = (search: SignInSearch = {}) => renderScreen(<SignInScreen {...search} />);

describe("Sign in", () => {
  it("leads with SSO and continues by email through the hosted sign-in", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    signIn();
    expect(await screen.findByRole("button", { name: "Continue with SSO" })).toBeInTheDocument();
    const next = screen.getByRole("button", { name: "Continue with email" });
    expect(next).toBeDisabled();
    await user.type(screen.getByLabelText("Work email"), "uma@acme.com");
    expect(next).toBeEnabled();
  });

  it("names the inviter when the visitor arrived from an invitation", async () => {
    signIn({ invite: "inv_acme", next: "/invite/inv_acme" });
    expect(await screen.findByText(/invited you to/)).toHaveTextContent(
      "Sam Lee invited you to Acme Data. Sign in to accept.",
    );
  });

  it("explains an ended session", async () => {
    signIn({ reason: "expired" });
    expect(await screen.findByText(/Your session ended after 24 hours/)).toBeInTheDocument();
    expect(screen.queryByText(/declined the sign-in/)).not.toBeInTheDocument();
  });

  it("explains an identity provider that declined", async () => {
    signIn({ reason: "denied", detail: "Okta returned “user not assigned to application”." });
    expect(
      await screen.findByText("Your identity provider declined the sign-in."),
    ).toBeInTheDocument();
    expect(screen.getByText(/user not assigned to application/)).toBeInTheDocument();
  });

  it("hides the development sign-in unless the API offers it", async () => {
    signIn();
    await screen.findByRole("button", { name: "Continue with SSO" });
    expect(screen.queryByText("Development sign-in")).not.toBeInTheDocument();
  });

  it("shows the development sign-in when the API offers it", async () => {
    server.use(
      http.get("/api/auth/providers", () => HttpResponse.json({ workos: false, devLogin: true })),
    );
    signIn();
    expect(await screen.findByText("Development sign-in")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue with SSO" })).not.toBeInTheDocument();
  });
});

describe("Create workspace", () => {
  it("lists the invitation waiting for this address and joins it", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    const router = renderScreen(<CreateWorkspaceScreen />);
    // The screen resolves the signed-in user (suspense) before it fetches invitations, so two
    // chained responses can exceed the 1 s default on a slow CI runner.
    expect(await screen.findByText("Waiting for you", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText(/Sam Lee invited you as/)).toHaveTextContent(
      "Sam Lee invited you as member · 2 projects · expires in 6 days",
    );
    await user.click(screen.getByRole("button", { name: "Join Acme Data" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/w/acme-data/p/acme-analytics"),
    );
  });

  it("derives the URL from the name and reports a taken one", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    renderScreen(<CreateWorkspaceScreen />);
    const name = await screen.findByLabelText("Workspace name");
    await user.type(name, "Acme Data");
    const slug = screen.getByLabelText("URL");
    expect(slug).toHaveValue("acme-data");
    expect(await screen.findByText("Already taken")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Create workspace/ })).toBeDisabled();
  });

  // Get started, not the wizard: a new workspace has neither a repository nor a warehouse yet.
  it("creates the workspace and opens Get started", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    const router = renderScreen(<CreateWorkspaceScreen />);
    await user.type(await screen.findByLabelText("Workspace name"), "Acme Labs Two");
    expect(screen.getByLabelText("URL")).toHaveValue("acme-labs-two");
    await screen.findByText("Available");
    await user.click(screen.getByRole("button", { name: /Create workspace/ }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/w/acme-labs-two/get-started"),
    );
  });
});

describe("Invitation", () => {
  it("shows the role, the projects and who is signed in, then accepts", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    invite({});
    const router = renderScreen(<InvitationScreen token="inv_acme" />);
    expect(
      await screen.findByRole("heading", { name: "Sam Lee invited you to Acme Data" }),
    ).toBeInTheDocument();
    expect(screen.getByText("work in the projects you are given access to")).toBeInTheDocument();
    expect(screen.getByText("acme-analytics")).toBeInTheDocument();
    expect(screen.getByText("uma@acme.example")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Accept and open acme-analytics" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/w/acme-data/p/acme-analytics"),
    );
  });

  it("explains a mismatched address instead of accepting it", async () => {
    invite({ state: "mismatch", email: "u.torres@acme.com" });
    renderScreen(<InvitationScreen token="inv_acme" />);
    expect(
      await screen.findByText("This invitation is for a different email."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Sign in as u.torres@acme.com" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Ask Sam to resend/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Accept and open/ })).not.toBeInTheDocument();
  });

  it("offers a renewal when the invitation has expired", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    invite({ state: "expired" });
    renderScreen(<InvitationScreen token="inv_acme" />);
    expect(await screen.findByText("This invitation expired on Sep 8.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Request a new invitation" }));
    expect(await screen.findByRole("button", { name: "Request sent" })).toBeDisabled();
    expect(screen.getByText("Sam Lee has the note.")).toBeInTheDocument();
  });

  it("declines the invitation and shows the declined state", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    invite({});
    server.use(http.post("/api/invites/:token/decline", () => HttpResponse.json({ ok: true })));
    renderScreen(<InvitationScreen token="inv_acme" />);
    await user.click(await screen.findByRole("button", { name: "Decline" }));
    expect(await screen.findByText("You declined this invitation.")).toBeInTheDocument();
    expect(screen.getByText(/Sam Lee has been told/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create a workspace" })).toHaveAttribute(
      "href",
      "/workspaces/new",
    );
  });

  it("reads a declined invitation as declined, not expired", async () => {
    invite({ state: "declined" });
    renderScreen(<InvitationScreen token="inv_acme" />);
    expect(await screen.findByText("You declined this invitation.")).toBeInTheDocument();
    expect(screen.queryByText(/expired on/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept and open" })).not.toBeInTheDocument();
  });

  it("sends a signed-out visitor to sign-in, keeping the token", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign, pathname: "/invite/inv_acme" });
    invite({ signedInAs: "" });
    renderScreen(<InvitationScreen token="inv_acme" />);
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("/sign-in?invite=inv_acme&next=%2Finvite%2Finv_acme"),
    );
    vi.unstubAllGlobals();
  });
});

describe("Session client redirects", () => {
  it("sends a first-time visitor straight to plain sign-in on a 401", async () => {
    vi.resetModules();
    const assign = vi.fn();
    vi.stubGlobal("location", {
      ...window.location,
      assign,
      pathname: "/w/acme-data",
      search: "",
    });
    server.use(
      http.get("/api/workspaces/acme-data", () => new HttpResponse(null, { status: 401 })),
    );
    const { api } = await import("@/lib/api/client");
    await expect(api("/api/workspaces/acme-data", z.object({}))).rejects.toThrow();
    expect(assign).toHaveBeenCalledWith("/sign-in?next=%2Fw%2Facme-data");
    vi.unstubAllGlobals();
  });

  it("sends a visitor whose session already loaded /api/me to sign-in with reason=expired", async () => {
    vi.resetModules();
    const assign = vi.fn();
    vi.stubGlobal("location", {
      ...window.location,
      assign,
      pathname: "/w/acme-data",
      search: "",
    });
    server.use(
      http.get("/api/me", () => HttpResponse.json({})),
      http.get("/api/workspaces/acme-data", () => new HttpResponse(null, { status: 401 })),
    );
    const { api } = await import("@/lib/api/client");
    // The tab loaded /api/me successfully at some point — a mismatched schema still marks the
    // tab as having had a session, since that happens before the response is validated.
    await api("/api/me", z.object({})).catch(() => {});
    await expect(api("/api/workspaces/acme-data", z.object({}))).rejects.toThrow();
    expect(assign).toHaveBeenCalledWith("/sign-in?reason=expired&next=%2Fw%2Facme-data");
    vi.unstubAllGlobals();
  });

  it("keeps the invite token ahead of the expired reason in the redirect", async () => {
    vi.resetModules();
    const assign = vi.fn();
    vi.stubGlobal("location", {
      ...window.location,
      assign,
      pathname: "/invite/inv_acme",
      search: "",
    });
    server.use(
      http.get("/api/me", () => HttpResponse.json({})),
      http.get("/api/invites/inv_acme/accept", () => new HttpResponse(null, { status: 401 })),
    );
    const { api } = await import("@/lib/api/client");
    await api("/api/me", z.object({})).catch(() => {});
    await expect(api("/api/invites/inv_acme/accept", z.object({}))).rejects.toThrow();
    expect(assign).toHaveBeenCalledWith(
      "/sign-in?invite=inv_acme&reason=expired&next=%2Finvite%2Finv_acme",
    );
    vi.unstubAllGlobals();
  });
});
