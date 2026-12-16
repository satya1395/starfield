import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const posthog = {
  init: vi.fn(),
  capture: vi.fn(),
  identify: vi.fn(),
  group: vi.fn(),
  reset: vi.fn(),
};

vi.mock("posthog-js", () => ({ default: posthog }));

async function loadAnalytics() {
  vi.resetModules();
  return await import("./analytics");
}

describe("analytics", () => {
  beforeEach(() => {
    for (const fn of Object.values(posthog)) fn.mockClear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("with no VITE_POSTHOG_KEY, never initialises and every helper is a no-op", async () => {
    vi.stubEnv("VITE_POSTHOG_KEY", "");
    const analytics = await loadAnalytics();

    analytics.initAnalytics();
    analytics.track("run_started", { workspace: "w" });
    analytics.trackPageview("/w/w/p/proj/runs");
    analytics.identify("user_1", { email: "a@b.com" });
    analytics.group("workspace", "w");
    analytics.resetAnalytics();

    expect(posthog.init).not.toHaveBeenCalled();
    expect(posthog.capture).not.toHaveBeenCalled();
    expect(posthog.identify).not.toHaveBeenCalled();
    expect(posthog.group).not.toHaveBeenCalled();
    expect(posthog.reset).not.toHaveBeenCalled();
  });

  it("with a key set, initialises once and forwards every call", async () => {
    vi.stubEnv("VITE_POSTHOG_KEY", "phc_test");
    vi.stubEnv("VITE_POSTHOG_HOST", "https://us.i.posthog.com");
    vi.stubEnv("MODE", "production");
    const analytics = await loadAnalytics();

    analytics.initAnalytics();
    expect(posthog.init).toHaveBeenCalledWith(
      "phc_test",
      expect.objectContaining({ api_host: "https://us.i.posthog.com" }),
    );

    analytics.track("run_started", { workspace: "w" });
    expect(posthog.capture).toHaveBeenCalledWith("run_started", { workspace: "w" });

    analytics.trackPageview("/w/w/p/proj/runs");
    expect(posthog.capture).toHaveBeenCalledWith(
      "$pageview",
      expect.objectContaining({ $current_url: "/w/w/p/proj/runs" }),
    );

    analytics.identify("user_1", { email: "a@b.com" });
    expect(posthog.identify).toHaveBeenCalledWith("user_1", { email: "a@b.com" });

    analytics.group("workspace", "w");
    expect(posthog.group).toHaveBeenCalledWith("workspace", "w");

    analytics.resetAnalytics();
    expect(posthog.reset).toHaveBeenCalled();
  });

  it("skips init in tests even with a key, since MODE is 'test'", async () => {
    vi.stubEnv("VITE_POSTHOG_KEY", "phc_test");
    vi.stubEnv("MODE", "test");
    const analytics = await loadAnalytics();

    analytics.initAnalytics();
    analytics.track("run_started");

    expect(posthog.init).not.toHaveBeenCalled();
    expect(posthog.capture).not.toHaveBeenCalled();
  });
});
