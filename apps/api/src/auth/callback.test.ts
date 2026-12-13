import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The WorkOS callback's "denied" redirect, tested without a real WorkOS: `env.ts` reads
 * WORKOS_CLIENT_ID / WORKOS_API_KEY once at import time, so they are set before `../app` (and
 * therefore `../env`) is first loaded in this file, and `fetch` is mocked rather than dialing
 * out. No database is touched — every case here returns before a user row is written.
 */
let createApp: typeof import("../app").createApp;

beforeAll(async () => {
  process.env.WORKOS_CLIENT_ID = "test-client-id";
  process.env.WORKOS_API_KEY = "test-api-key";
  // `env.ts` reads process.env once; if an earlier file in this worker loaded it, the values
  // above are ignored and the callback answers 400 "not configured" (CI, 2026-09-15). A fresh
  // module registry makes the import below see this file's environment.
  vi.resetModules();
  ({ createApp } = await import("../app"));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GET /api/auth/callback — denied", () => {
  it("redirects to sign-in with a fixed message when WorkOS reports an error", async () => {
    const app = createApp();
    const res = await app.request("/api/auth/callback?error=access_denied");
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get("location") ?? "");
    expect(url.pathname).toBe("/sign-in");
    expect(url.searchParams.get("reason")).toBe("denied");
    expect(url.searchParams.get("detail")).toBe("Your identity provider declined the request.");
  });

  it("never echoes the identity provider's own text into the redirect", async () => {
    const app = createApp();
    const res = await app.request(
      `/api/auth/callback?error=access_denied&error_description=${encodeURIComponent("<script>steal()</script>")}`,
    );
    const url = new URL(res.headers.get("location") ?? "");
    expect(url.searchParams.get("detail")).not.toContain("script");
  });

  it("keeps next and invite through the denied redirect, so a retry lands in the same place", async () => {
    const app = createApp();
    const state = Buffer.from(
      JSON.stringify({ next: "/w/acme", invite: "inv_abc" }),
      "utf8",
    ).toString("base64url");
    const res = await app.request(`/api/auth/callback?error=access_denied&state=${state}`);
    const url = new URL(res.headers.get("location") ?? "");
    expect(url.searchParams.get("next")).toBe("/w/acme");
    expect(url.searchParams.get("invite")).toBe("inv_abc");
  });

  it("drops a protocol-relative next, which would send the browser to another site", async () => {
    const app = createApp();
    const state = Buffer.from(JSON.stringify({ next: "//evil.example/x" }), "utf8").toString(
      "base64url",
    );
    const res = await app.request(`/api/auth/callback?error=access_denied&state=${state}`);
    const url = new URL(res.headers.get("location") ?? "");
    expect(url.searchParams.get("next")).toBeNull();
  });

  it("falls back to a generic denied message for an error code it does not recognize", async () => {
    const app = createApp();
    const res = await app.request("/api/auth/callback?error=server_error");
    const url = new URL(res.headers.get("location") ?? "");
    expect(url.searchParams.get("detail")).toBe(
      "Your identity provider could not complete the sign-in.",
    );
  });

  it("redirects to the denied notice, not a 400, when WorkOS rejects the code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 400 })),
    );
    const app = createApp();
    const res = await app.request("/api/auth/callback?code=bad-code");
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get("location") ?? "");
    expect(url.pathname).toBe("/sign-in");
    expect(url.searchParams.get("reason")).toBe("denied");
  });

  it("redirects to the denied notice when there is no code and no error", async () => {
    const app = createApp();
    const res = await app.request("/api/auth/callback");
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get("location") ?? "");
    expect(url.searchParams.get("reason")).toBe("denied");
  });
});
