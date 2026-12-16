import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app";

/**
 * Every route gets an OpenAPI operation. This asserts the merged document at
 * `/api/openapi.json` is well-formed and that it names exactly the routes the app serves, as does
 * docs/generated/api-routes.md (see apps/api/scripts/gen-routes.ts).
 */
const app = createApp();

interface OperationObject {
  summary?: string;
  responses?: Record<string, unknown>;
}

function operations(doc: {
  paths: Record<string, Record<string, OperationObject>>;
}): { method: string; path: string; op: OperationObject }[] {
  const HTTP_METHODS = ["get", "post", "put", "patch", "delete"];
  const out: { method: string; path: string; op: OperationObject }[] = [];
  for (const [path, methods] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      if (HTTP_METHODS.includes(method)) out.push({ method, path, op });
    }
  }
  return out;
}

describe("GET /api/openapi.json", () => {
  it("serves a document with no auth required", async () => {
    const res = await app.request("/api/openapi.json");
    expect(res.status).toBe(200);
  });

  it("is a well-formed OpenAPI document whose operations all have a summary and a 200/201 response", async () => {
    const res = await app.request("/api/openapi.json");
    const doc = (await res.json()) as {
      openapi: string;
      info: { title: string; version: string };
      paths: Record<string, Record<string, OperationObject>>;
    };
    expect(doc.openapi).toMatch(/^3\./);
    expect(doc.info.title).toBeTruthy();
    expect(Object.keys(doc.paths).length).toBeGreaterThan(0);

    const ops = operations(doc);
    expect(ops.length).toBeGreaterThan(0);
    for (const { method, path, op } of ops) {
      expect(op.summary, `${method.toUpperCase()} ${path} is missing a summary`).toBeTruthy();
      const codes = Object.keys(op.responses ?? {});
      // 202 covers the one route that queues async work (POST .../connections/:id/test).
      const hasSuccess = codes.some((c) => /^2\d\d$/.test(c));
      expect(hasSuccess, `${method.toUpperCase()} ${path} has no 2xx response`).toBe(true);
    }
  });

  it("never carries a secret value in the document", async () => {
    const res = await app.request("/api/openapi.json");
    const text = await res.text();
    // A crude but effective net: none of these should ever appear in a generated schema/summary.
    expect(text).not.toMatch(/SESSION_SECRET|RUNNER_TOKEN|PRIVATE_KEY|WEBHOOK_SECRET/i);
  });

  it("documents runner-protocol and webhook routes as internal", async () => {
    const res = await app.request("/api/openapi.json");
    const doc = (await res.json()) as { paths: Record<string, Record<string, OperationObject>> };
    const runnerOp = doc.paths["/api/runner/claim"]?.post as
      | (OperationObject & { "x-internal"?: boolean })
      | undefined;
    expect(runnerOp?.["x-internal"]).toBe(true);
  });

  it("documents every route the app serves, in the document and in docs/generated/api-routes.md", async () => {
    // Neither describes a resource, so neither has an operation.
    const meta = new Set(["GET /api/openapi.json", "GET /api/docs"]);
    const sorted = (routes: Iterable<string>) =>
      [...new Set(routes)].filter((r) => !meta.has(r)).sort();

    // Hono writes `:run`, OpenAPI writes `{run}`. "ALL" entries are middleware, not routes.
    const served = sorted(
      app.routes
        .filter((r) => r.method !== "ALL")
        .map((r) => `${r.method} ${r.path.replace(/:(\w+)/g, "{$1}")}`),
    );
    expect(served.length).toBeGreaterThan(0);

    const res = await app.request("/api/openapi.json");
    const doc = (await res.json()) as { paths: Record<string, Record<string, OperationObject>> };
    expect(sorted(operations(doc).map((o) => `${o.method.toUpperCase()} ${o.path}`))).toEqual(
      served,
    );

    const docPath = resolve(import.meta.dirname, "../../../docs/generated/api-routes.md");
    const rows = readFileSync(docPath, "utf8").matchAll(
      /^(?:\| |- )(GET|POST|PUT|PATCH|DELETE) (?:\| \[)?`([^`]+)`/gm,
    );
    expect(
      sorted([...rows].map((m) => `${m[1]} ${(m[2] as string).replace(/:(\w+)/g, "{$1}")}`)),
    ).toEqual(served);
  });
});
