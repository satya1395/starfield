import type { JoinPolicy } from "@starfield/contracts";
import { isPublicEmailDomain } from "@starfield/contracts";
import { Button, cn, Field, Input, Picker, toast } from "@starfield/ui";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, Clock } from "lucide-react";
import { useMemo, useState } from "react";
import { AuthCard } from "@/features/onboarding/AuthLayout";
import { slugAvailableQuery, useCreateWorkspace } from "@/lib/api/queries";

/** "Acme Data" → "acme-data". The user may edit the result; we stop deriving once they do. */
export function slugify(name: string) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/** The zones the browser knows, with the browser's own first so the default needs no scrolling. */
function useTimezones(current: string) {
  return useMemo(() => {
    const all =
      typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [current];
    const rest = all.filter((z) => z !== current);
    return [current, ...rest].map((id) => ({ id, label: id, meta: offsetLabel(id) }));
  }, [current]);
}

/** "UTC−7 now" — the offset the zone is on today, not a fixed one. */
export function offsetLabel(zone: string) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "shortOffset",
    }).formatToParts(new Date());
    const name = parts.find((p) => p.type === "timeZoneName")?.value ?? "UTC";
    return `${name.replace("GMT", "UTC").replace("-", "−")} now`;
  } catch {
    return "";
  }
}

const policies: { id: JoinPolicy; title: (domain: string) => string; body: string }[] = [
  {
    id: "domain",
    title: (domain) => `Anyone at ${domain}`,
    body: "Teammates with that email domain join as members when they sign in.",
  },
  {
    id: "invite",
    title: () => "Invited people only",
    body: "You add each person. Best when contractors share your domain.",
  },
];

export function CreateWorkspaceForm({ email }: { email: string }) {
  const navigate = useNavigate();
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [timezone, setTimezone] = useState(browserZone);
  // Default to admitting the signer's domain, except for free-mail addresses where that
  // would admit strangers.
  const [joinPolicy, setJoinPolicy] = useState<JoinPolicy>(() => {
    const d = email.split("@")[1] ?? "";
    return d && !isPublicEmailDomain(d) ? "domain" : "invite";
  });
  const zones = useTimezones(browserZone);
  const create = useCreateWorkspace();
  const domain = email.split("@")[1] ?? "";

  const wellFormed = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug) && slug.length >= 3;
  const { data: availability, isFetching } = useQuery(slugAvailableQuery(slug, wellFormed));
  const slugError =
    slug.length === 0
      ? undefined
      : !wellFormed
        ? "At least 3 characters: lower-case letters, numbers and dashes"
        : availability && !availability.available && availability.slug === slug
          ? availability.reason
          : undefined;
  const ready = name.trim().length > 0 && wellFormed && !slugError && !isFetching;

  return (
    <AuthCard>
      <div className="flex flex-col gap-1">
        <h1 className="text-xl leading-7 font-semibold tracking-tight">Create a workspace</h1>
        <p className="text-fg-muted">
          A workspace holds your projects, warehouse connections and team. You can rename it later;
          the URL cannot change.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Workspace name">
          {({ id }) => (
            <Input
              id={id}
              autoFocus
              placeholder="Acme Data"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (!slugEdited) setSlug(slugify(e.target.value));
              }}
            />
          )}
        </Field>
        <Field
          label="URL"
          error={slugError}
          hint={
            !slugError && availability?.available && availability.slug === slug
              ? "Available"
              : undefined
          }
        >
          {({ id, invalid }) => (
            <div
              className={cn(
                "flex h-[32px] items-center overflow-hidden rounded-sm border bg-surface",
                invalid ? "border-err-border" : "border-border",
              )}
            >
              <span className="flex h-full items-center border-r border-border bg-surface-inset px-2 font-mono text-sm text-fg-subtle">
                example.com/w/
              </span>
              <input
                id={id}
                className="h-full min-w-0 flex-1 bg-transparent px-2 font-mono text-sm text-fg outline-none"
                value={slug}
                onChange={(e) => {
                  setSlugEdited(true);
                  setSlug(slugify(e.target.value));
                }}
              />
            </div>
          )}
        </Field>
      </div>

      <Field
        label="Schedules run in"
        hint="Job schedules and daily summaries use this zone. Each job can override it."
      >
        {() => (
          <Picker
            items={zones}
            value={timezone}
            onValueChange={(id) => setTimezone(id)}
            searchPlaceholder="Search zones"
            aria-label="Schedule timezone"
            triggerMeta
            limit={10}
          />
        )}
      </Field>

      <div className="flex flex-col gap-2">
        <span className="text-base font-medium">Who signs in</span>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {policies.map((p) => {
            const selected = joinPolicy === p.id;
            const disabled = p.id === "domain" && (!domain || isPublicEmailDomain(domain));
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={selected}
                disabled={disabled}
                onClick={() => setJoinPolicy(p.id)}
                className={cn(
                  "flex flex-col gap-0.5 rounded-md border px-3 py-2.5 text-left transition-colors",
                  selected
                    ? "border-accent bg-selected ring-1 ring-accent"
                    : "border-border bg-surface hover:border-border-strong hover:bg-hover",
                  disabled && "pointer-events-none opacity-50",
                )}
              >
                <span className="font-medium">{p.title(domain)}</span>
                <span className="text-sm text-fg-muted">{p.body}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center gap-3 border-t border-border-subtle pt-4">
        <span className="flex-1 text-sm text-fg-subtle">
          <Clock className="mr-1.5 inline size-3.5 align-[-2px]" aria-hidden />
          Next: three steps to your first run — or try the sample project, which needs none of them.
        </span>
        <Button
          variant="primary"
          size="lg"
          disabled={!ready}
          loading={create.isPending}
          onClick={() =>
            create.mutate(
              { name: name.trim(), slug, timezone, joinPolicy },
              {
                // Get started, not the wizard: a new workspace has no repository or warehouse
                // yet, so the wizard cannot be finished — and the sample project needs neither.
                onSuccess: (ws) =>
                  navigate({
                    to: "/w/$workspace/$section",
                    params: { workspace: ws.slug, section: "get-started" },
                  }),
                onError: (e) =>
                  toast.error(e instanceof Error ? e.message : "Could not create the workspace"),
              },
            )
          }
        >
          Create workspace
          <ArrowRight className="size-3.5" aria-hidden />
        </Button>
      </div>
    </AuthCard>
  );
}
