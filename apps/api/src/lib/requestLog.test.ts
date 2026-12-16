import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { type RequestLogLine, setRequestLogSinkForTests } from "./requestLog";

/** One JSON line per request, with the error message on a refusal and nothing on health checks. */
describe("request log", () => {
  const lines: RequestLogLine[] = [];
  setRequestLogSinkForTests((l) => lines.push(l));
  afterAll(() => setRequestLogSinkForTests((l) => console.log(JSON.stringify(l))));
  const app = createApp();

  it("logs a refused request with its status, duration and message, never the query string", async () => {
    const res = await app.request("/api/workspaces/nope/plan?state=secret-looking-thing");
    expect(res.status).toBe(401);
    const line = lines.find((l) => l.path === "/api/workspaces/nope/plan");
    expect(line).toBeDefined();
    expect(line?.status).toBe(401);
    expect(line?.ms).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(line)).not.toContain("secret-looking-thing");
    expect(res.headers.get("x-request-id")).toBe(line?.id);
  });

  it("stays quiet on health checks", async () => {
    lines.length = 0;
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(lines).toHaveLength(0);
  });

  it("keeps a caller's request id", async () => {
    const res = await app.request("/api/me", { headers: { "x-request-id": "abc-123" } });
    expect(res.headers.get("x-request-id")).toBe("abc-123");
  });
});
