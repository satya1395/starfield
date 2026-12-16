import { Button, Field, Input, toast } from "@starfield/ui";
import { useQuery } from "@tanstack/react-query";
import { Clock, LogIn, UserPlus } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { AuthCard, AuthLayout, BrandMark } from "@/features/onboarding/AuthLayout";
import { api } from "@/lib/api/client";
import { inviteQuery } from "@/lib/api/queries";

const Providers = z.object({ workos: z.boolean(), devLogin: z.boolean() });

export interface SignInSearch {
  next?: string;
  invite?: string;
  reason?: "expired" | "denied";
  detail?: string;
}

/** The invitation banner reads the same endpoint the invitation screen does. */
function InvitationBanner({ token }: { token: string }) {
  const { data } = useQuery(inviteQuery(token));
  if (!data) return null;
  return (
    <div className="flex items-center gap-2.5 rounded-md border border-ok-border bg-ok-subtle px-3.5 py-2.5 text-ok-fg">
      <UserPlus className="size-4 shrink-0" aria-hidden />
      <span className="flex-1">
        <span className="font-medium">{data.inviter.name}</span> invited you to{" "}
        <span className="font-medium">{data.workspace.name}</span>. Sign in to accept.
      </span>
    </div>
  );
}

/**
 * The front door. `invite` names the invitation the visitor arrived with, `reason` says why
 * they are here again (an ended session, or an identity provider that declined), and `next`
 * is where to land — all three survive the round trip through WorkOS.
 */
export function SignInScreen({ next, invite, reason, detail }: SignInSearch) {
  const { data } = useQuery({
    queryKey: ["auth-providers"],
    queryFn: () => api("/api/auth/providers", Providers),
  });
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const valid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);

  const ssoHref = (loginHint?: string) => {
    const params = new URLSearchParams();
    if (loginHint) params.set("login_hint", loginHint);
    if (next) params.set("next", next);
    if (invite) params.set("invite", invite);
    const q = params.toString();
    return `/api/auth/login${q ? `?${q}` : ""}`;
  };
  const landing = () =>
    invite
      ? `/invite/${encodeURIComponent(invite)}`
      : next?.startsWith("/") && !next.startsWith("//")
        ? next
        : "/";
  const devLogin = async () => {
    setBusy(true);
    try {
      await api("/api/auth/dev-login", z.object({ ok: z.boolean() }), {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      location.assign(landing());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Sign-in failed");
      setBusy(false);
    }
  };

  return (
    <AuthLayout width={400}>
      {invite ? <InvitationBanner token={invite} /> : null}
      {reason === "expired" ? (
        <div className="flex items-center gap-2.5 rounded-md border border-warn-border bg-warn-subtle px-3.5 py-2.5 text-warn-fg">
          <Clock className="size-4 shrink-0" aria-hidden />
          <span className="flex-1">
            Your session ended after 24 hours. Sign in again to continue.
          </span>
        </div>
      ) : null}
      {reason === "denied" ? (
        <div className="flex flex-col gap-0.5 rounded-md border border-err-border bg-err-subtle px-3.5 py-2.5 text-err-fg">
          <span className="font-medium">Your identity provider declined the sign-in.</span>
          <span className="text-sm">
            {detail
              ? `${detail} Ask your IT admin to fix it, then try again.`
              : "Ask your IT admin to assign you to starfield, then try again."}
          </span>
        </div>
      ) : null}

      <AuthCard>
        <BrandMark />
        <div className="flex flex-col gap-1">
          <h1 className="text-xl leading-7 font-semibold tracking-tight">Sign in</h1>
          <p className="text-fg-muted">
            Use the account your team set up. One sign-in reaches every workspace you belong to.
          </p>
        </div>

        {data?.workos ? (
          <>
            <Button variant="primary" size="lg" onClick={() => location.assign(ssoHref())}>
              <LogIn className="size-4" aria-hidden />
              Continue with SSO
            </Button>
            <div className="flex items-center gap-2.5 text-sm text-neutral">
              <span className="h-px flex-1 bg-border-subtle" />
              <span>or</span>
              <span className="h-px flex-1 bg-border-subtle" />
            </div>
            <div className="flex flex-col gap-3">
              <Field
                label="Work email"
                hint="We email you a one-time code. No password to remember."
              >
                {({ id, describedBy }) => (
                  <Input
                    id={id}
                    mono
                    type="email"
                    autoComplete="email"
                    placeholder="you@company.com"
                    aria-describedby={describedBy}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                )}
              </Field>
              <Button
                variant="secondary"
                size="md"
                disabled={!valid}
                onClick={() => location.assign(ssoHref(email))}
              >
                Continue with email
              </Button>
            </div>
          </>
        ) : null}

        {data?.devLogin ? (
          <div className="flex flex-col gap-3 border-t border-border-subtle pt-4">
            <span className="text-2xs font-semibold tracking-wider text-fg-subtle uppercase">
              Development sign-in
            </span>
            <Field label="Seeded user email" hint="Any seeded user">
              {({ id }) => (
                <Input
                  id={id}
                  mono
                  placeholder="uma@acme.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              )}
            </Field>
            <Button
              variant={data.workos ? "secondary" : "primary"}
              size="lg"
              loading={busy}
              disabled={!valid}
              onClick={devLogin}
            >
              Continue
            </Button>
          </div>
        ) : null}
      </AuthCard>

      <p className="flex justify-center gap-1.5 text-fg-muted">
        <span>New to starfield?</span>
        <span>Create a workspace after you sign in</span>
      </p>
    </AuthLayout>
  );
}
