import { Button } from "@starfield/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { AuthLayout, BrandMark } from "@/features/onboarding/AuthLayout";
import { CreateWorkspaceForm } from "@/features/onboarding/CreateWorkspaceForm";
import { PendingInvites } from "@/features/onboarding/PendingInvites";
import { meQuery, useLogout } from "@/lib/api/queries";

/**
 * Where a signed-in user with no workspace lands, and where anyone starts another one.
 * Invitations already waiting for their address come first; the form is the alternative.
 */
export function CreateWorkspaceScreen() {
  const { data: me } = useSuspenseQuery(meQuery());
  const logout = useLogout();
  return (
    <AuthLayout width={560}>
      <div className="flex items-center gap-3">
        <BrandMark />
        <span className="flex-1" />
        <span className="text-sm text-fg-subtle">
          Signed in as <span className="font-mono">{me.user.email}</span>
        </span>
        <Button variant="link" loading={logout.isPending} onClick={() => logout.mutate()}>
          Sign out
        </Button>
      </div>
      <PendingInvites />
      <CreateWorkspaceForm email={me.user.email} />
    </AuthLayout>
  );
}
