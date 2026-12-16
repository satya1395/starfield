import { Button, EmptyState, Spinner, toast } from "@starfield/ui";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { z } from "zod";
import { AuthCard, AuthLayout, BrandMark } from "@/features/onboarding/AuthLayout";
import { api } from "@/lib/api/client";
import {
  inviteQuery,
  useAcceptInvite,
  useDeclineInvite,
  useRequestInviteRenewal,
} from "@/lib/api/queries";

/** The card an invalid or missing token gets, used by the route's error boundary too. */
export function InvalidInvitation() {
  return (
    <AuthLayout width={440}>
      <AuthCard>
        <BrandMark />
        <EmptyState
          title="This invitation link is not valid"
          description="Check the link in the email, or ask the person who invited you to send a new one."
        />
      </AuthCard>
    </AuthLayout>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-3 border-b border-border-subtle px-3.5 py-2.5 last:border-b-0">
      <span className="text-fg-muted">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/**
 * An invitation link. The API decides the state (ok / wrong address / expired / already used)
 * from the token and the session, so this screen renders one answer and the one action it has.
 */
export function InvitationScreen({ token }: { token: string }) {
  const navigate = useNavigate();
  const { data } = useQuery(inviteQuery(token));
  const accept = useAcceptInvite();
  const decline = useDeclineInvite();
  const renewal = useRequestInviteRenewal();

  if (!data)
    return (
      <AuthLayout width={440}>
        <AuthCard>
          <Spinner />
        </AuthCard>
      </AuthLayout>
    );

  // Not signed in yet: the token rides along so sign-in can name the inviter and come back here.
  if (!data.signedInAs) {
    location.assign(
      `/sign-in?invite=${encodeURIComponent(token)}&next=${encodeURIComponent(`/invite/${token}`)}`,
    );
    return null;
  }

  const openAfterAccept = (r: { workspaceSlug: string; projectSlug: string | null }) =>
    r.projectSlug
      ? navigate({
          to: "/w/$workspace/p/$project",
          params: { workspace: r.workspaceSlug, project: r.projectSlug },
        })
      : navigate({ to: "/w/$workspace", params: { workspace: r.workspaceSlug } });
  const firstProject = data.projects[0]?.slug ?? null;

  return (
    <AuthLayout width={440}>
      <AuthCard>
        <BrandMark />
        <div className="flex items-center gap-3">
          <span
            aria-hidden
            className="flex size-10 items-center justify-center rounded-pill bg-sidebar-bg text-base font-semibold text-sidebar-fg-strong"
          >
            {data.inviter.initials}
          </span>
          <div className="flex flex-col">
            <h1 className="text-lg leading-[22px] font-semibold tracking-tight">
              {data.inviter.name} invited you to {data.workspace.name}
            </h1>
            <span className="text-sm text-fg-muted">
              {[data.inviter.email, `sent ${data.sent}`].filter(Boolean).join(" · ")}
            </span>
          </div>
        </div>

        {data.state === "ok" && !decline.isSuccess ? (
          <>
            <div className="flex flex-col rounded-md border border-border">
              <Row label="Your role">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium capitalize">{data.role}</span>
                  <span className="text-sm text-fg-subtle">{data.roleDescription}</span>
                </span>
              </Row>
              <Row label="Projects">
                {data.projects.length === 0 ? (
                  <span className="text-sm text-fg-subtle">
                    None yet — an admin adds you to projects once you are in.
                  </span>
                ) : (
                  <div className="flex flex-col gap-1">
                    {data.projects.map((p) => (
                      <span key={p.slug} className="flex items-center gap-2">
                        <span className="font-mono text-sm">{p.slug}</span>
                        <span className="text-sm text-fg-subtle">{p.role}</span>
                      </span>
                    ))}
                  </div>
                )}
              </Row>
              <Row label="Signed in as">
                <span className="font-mono text-sm">{data.signedInAs}</span>
              </Row>
            </div>
            <div className="flex items-center gap-2.5">
              <Button
                variant="primary"
                size="lg"
                loading={accept.isPending}
                disabled={decline.isPending}
                onClick={() =>
                  accept.mutate(token, {
                    onSuccess: openAfterAccept,
                    onError: (e) =>
                      toast.error(e instanceof Error ? e.message : "Could not accept"),
                  })
                }
              >
                Accept and open {firstProject ?? data.workspace.name}
              </Button>
              <Button
                variant="ghost"
                size="lg"
                loading={decline.isPending}
                disabled={accept.isPending}
                onClick={() =>
                  decline.mutate(token, {
                    onError: (e) =>
                      toast.error(e instanceof Error ? e.message : "Could not decline"),
                  })
                }
              >
                Decline
              </Button>
            </div>
          </>
        ) : null}

        {data.state === "declined" || decline.isSuccess ? (
          <div className="flex flex-col gap-1 rounded-md border border-border bg-surface-inset px-3.5 py-3">
            <span className="font-medium">You declined this invitation.</span>
            <span className="text-sm text-fg-muted">
              {data.inviter.name} has been told.{" "}
              <a className="text-accent hover:underline" href="/workspaces/new">
                Create a workspace
              </a>{" "}
              instead.
            </span>
          </div>
        ) : null}

        {data.state === "mismatch" ? (
          <>
            <div className="flex flex-col gap-1 rounded-md border border-warn-border bg-warn-subtle px-3.5 py-3 text-warn-fg">
              <span className="font-medium">This invitation is for a different email.</span>
              <span className="text-sm">
                It was sent to <span className="font-mono">{data.email}</span>; you are signed in as{" "}
                <span className="font-mono">{data.signedInAs}</span>. Invitations stay with the
                address they were sent to.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                variant="primary"
                size="lg"
                onClick={async () => {
                  await api("/api/auth/logout", z.object({ ok: z.boolean() }), { method: "POST" });
                  location.assign(`/sign-in?invite=${encodeURIComponent(token)}`);
                }}
              >
                Sign in as {data.email}
              </Button>
              <Button
                variant="link"
                loading={renewal.isPending}
                onClick={() =>
                  renewal.mutate(token, {
                    onSuccess: () =>
                      toast.success(
                        `Asked ${data.inviter.name} to resend it to ${data.signedInAs}`,
                      ),
                    onError: (e) =>
                      toast.error(e instanceof Error ? e.message : "Could not send the note"),
                  })
                }
              >
                Ask {data.inviter.name.split(" ")[0]} to resend it to {data.signedInAs}
              </Button>
            </div>
          </>
        ) : null}

        {data.state === "expired" || data.state === "accepted" ? (
          <>
            <div className="flex flex-col gap-1 rounded-md border border-border bg-surface-inset px-3.5 py-3">
              <span className="font-medium">
                {data.state === "accepted"
                  ? "This invitation has already been used."
                  : `This invitation expired on ${data.expiresOn}.`}
              </span>
              <span className="text-sm text-fg-muted">
                {data.state === "accepted"
                  ? `If you still need access, ${data.inviter.name} can send a new one from Members & access.`
                  : `Invitations last 7 days. ${data.inviter.name} can send a new one from Members & access.`}
              </span>
            </div>
            <div className="flex items-center gap-2.5">
              <Button
                variant="secondary"
                size="lg"
                loading={renewal.isPending}
                disabled={renewal.isSuccess}
                onClick={() =>
                  renewal.mutate(token, {
                    onError: (e) =>
                      toast.error(e instanceof Error ? e.message : "Could not send the note"),
                  })
                }
              >
                {renewal.isSuccess ? "Request sent" : "Request a new invitation"}
              </Button>
              <span className="text-sm text-fg-subtle">
                {renewal.isSuccess
                  ? `${data.inviter.name} has the note.`
                  : `Sends ${data.inviter.name} a note with your email.`}
              </span>
            </div>
          </>
        ) : null}
      </AuthCard>
    </AuthLayout>
  );
}
