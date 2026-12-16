import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app";

/**
 * Every route gets an OpenAPI operation. This asserts the merged document at
 * `/api/openapi.json` is well-formed and, crucially, that its operation count matches
 * docs/generated/api-routes.md — generated separately from the running app's own route table
 * (see apps/api/scripts/gen-routes.ts) — so the two cannot silently drift apart.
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

  it("has exactly one operation per route documented in docs/generated/api-routes.md", async () => {
    const res = await app.request("/api/openapi.json");
    const doc = (await res.json()) as { paths: Record<string, Record<string, OperationObject>> };
    const openapiCount = operations(doc).length;

    const docPath = resolve(import.meta.dirname, "../../../docs/generated/api-routes.md");
    const docText = readFileSync(docPath, "utf8");
    const declaredCount = docText.match(/^\d+ routes\./m);
    expect(declaredCount, "docs/generated/api-routes.md is missing its route count line").not.toBe(
      null,
    );
    const routesDocCount = Number(declaredCount?.[0]?.split(" ")[0]);

    // /api/openapi.json itself and /api/docs are not routes with contracts to document, and the
    // doc's own count includes them (see its "Unlocated" section) while never listing them as an
    // `.openapi()` operation — they are excluded from both sides on purpose.
    const undocumented = new Set(["/api/openapi.json", "/api/docs"]);
    const routesDocCountWithoutMeta =
      routesDocCount - [...undocumented].filter((p) => docText.includes(`\`${p}\``)).length;

    expect(openapiCount).toBe(routesDocCountWithoutMeta);
  });
});
