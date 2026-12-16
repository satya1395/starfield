import { Button, toast } from "@starfield/ui";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { myInvitesQuery, useAcceptInvite } from "@/lib/api/queries";

/**
 * Invitations already waiting for this address, above the create form: joining one is almost
 * always what the person came for, so it leads and creating a workspace is the alternative.
 */
export function PendingInvites() {
  const { data } = useQuery(myInvitesQuery());
  const accept = useAcceptInvite();
  const navigate = useNavigate();
  if (!data?.length) return null;
  return (
    <>
      <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface px-5 py-4">
        <span className="text-xs font-medium tracking-wider text-neutral uppercase">
          Waiting for you
        </span>
        {data.map((invite) => (
          <div key={invite.token} className="flex items-center gap-3">
            <span
              aria-hidden
              className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-accent-subtle font-semibold text-accent-fg"
            >
              {invite.workspaceInitials}
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">{invite.workspaceName}</span>
              <span className="text-sm text-fg-muted">
                {invite.inviterName} invited you as{" "}
                <span className="font-medium text-fg">{invite.role}</span>
                {invite.projects ? ` · ${invite.projects}` : ""} · {invite.expires}
              </span>
            </div>
            <Button
              variant="primary"
              size="lg"
              loading={accept.isPending && accept.variables === invite.token}
              onClick={() =>
                accept.mutate(invite.token, {
                  onSuccess: (r) =>
                    r.projectSlug
                      ? navigate({
                          to: "/w/$workspace/p/$project",
                          params: { workspace: r.workspaceSlug, project: r.projectSlug },
                        })
                      : navigate({
                          to: "/w/$workspace",
                          params: { workspace: r.workspaceSlug },
                        }),
                  onError: (e) =>
                    toast.error(e instanceof Error ? e.message : "Could not join the workspace"),
                })
              }
            >
              Join {invite.workspaceName}
            </Button>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2.5 px-1 text-sm text-neutral">
        <span className="h-px flex-1 bg-border" />
        <span>or start a new one</span>
        <span className="h-px flex-1 bg-border" />
      </div>
    </>
  );
}
