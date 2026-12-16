import posthog from "posthog-js";

/**
 * PostHog product analytics for the console. Off by default: with no `VITE_POSTHOG_KEY` the SDK is
 * never initialised and every helper below is a no-op, so a build (or a test run) without the key
 * makes no network calls and loads no third-party script. Also off in tests
 * (`import.meta.env.MODE === "test"`, which vitest sets) and when the browser sends Do Not Track.
 *
 * Route changes call `trackPageview` from the router subscription in `main.tsx`. `identify` runs
 * once `/api/me` resolves (`WorkspaceShell`), `group` when a workspace shell mounts, and `reset` on
 * sign out (`useLogout` in `queries.ts`). Product events are one `track()` call at the mutation's
 * `onSuccess` — keep event names stable.
 */

const key = import.meta.env.VITE_POSTHOG_KEY;
const host = import.meta.env.VITE_POSTHOG_HOST || "https://us.i.posthog.com";
const dnt =
  typeof navigator !== "undefined" &&
  (navigator.doNotTrack === "1" ||
    (window as unknown as { doNotTrack?: string }).doNotTrack === "1");

let enabled = false;

export function initAnalytics() {
  if (!key || import.meta.env.MODE === "test" || dnt) return;
  posthog.init(key, {
    api_host: host,
    capture_pageview: false, // the router subscription in main.tsx calls trackPageview instead
    persistence: "localStorage+cookie",
  });
  enabled = true;
}

export function trackPageview(pathname: string) {
  if (!enabled) return;
  posthog.capture("$pageview", { $current_url: pathname });
}

export function track(event: string, props?: Record<string, unknown>) {
  if (!enabled) return;
  posthog.capture(event, props);
}

export function identify(id: string, props?: Record<string, unknown>) {
  if (!enabled) return;
  posthog.identify(id, props);
}

export function group(type: string, groupKey: string) {
  if (!enabled) return;
  posthog.group(type, groupKey);
}

export function resetAnalytics() {
  if (!enabled) return;
  posthog.reset();
}
