import { describe, expect, it } from "vitest";
import { queueDepth } from "./index";

/**
 * `OldestQueuedRun` is the alarm that says runs are not starting, and its whole input is
 * this function. An empty queue must report 0 rather than nothing, or a stalled queue and a
 * scheduler that stopped ticking would look identical on the graph.
 */
const now = new Date("2026-09-15T12:00:00Z");
const ago = (seconds: number) => ({ createdAt: new Date(now.getTime() - seconds * 1000) });

describe("queueDepth", () => {
  it("counts an empty queue as zero deep and zero old", () => {
    expect(queueDepth([], now)).toEqual({ count: 0, oldestAgeSeconds: 0 });
  });

  it("reports the age of the oldest row, whatever order they arrive in", () => {
    expect(queueDepth([ago(30), ago(600), ago(5)], now)).toEqual({
      count: 3,
      oldestAgeSeconds: 600,
    });
  });

  it("rounds to whole seconds", () => {
    expect(queueDepth([{ createdAt: new Date(now.getTime() - 1600) }], now).oldestAgeSeconds).toBe(
      2,
    );
  });

  it("never reports a negative age for a row written a tick ahead of this clock", () => {
    // The API and Postgres clocks differ by milliseconds; a negative age would read as a healthy
    // queue on the graph.
    expect(queueDepth([{ createdAt: new Date(now.getTime() + 500) }], now).oldestAgeSeconds).toBe(
      0,
    );
  });
});
