import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "../env";
import { dbtLineOf, METRICS_NAMESPACE, metric } from "./metrics";

describe("metric", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const emitted = (fn: () => void) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    fn();
    expect(log).toHaveBeenCalledTimes(1);
    const [line] = log.mock.calls[0] ?? [];
    expect(typeof line).toBe("string");
    // One line: the awslogs driver turns each stdout line into one log event.
    expect(line).not.toContain("\n");
    return JSON.parse(line as string);
  };

  it("writes one Embedded Metric Format line with the Stage dimension", () => {
    const before = Date.now();
    const doc = emitted(() => metric("RunnerClaimFailed"));
    expect(doc).toEqual({
      _aws: {
        Timestamp: expect.any(Number),
        CloudWatchMetrics: [
          {
            Namespace: METRICS_NAMESPACE,
            Dimensions: [["Stage"]],
            Metrics: [{ Name: "RunnerClaimFailed", Unit: "Count" }],
          },
        ],
      },
      Stage: env.STAGE,
      RunnerClaimFailed: 1,
    });
    expect(METRICS_NAMESPACE).toBe("starfield");
    // Milliseconds since the epoch, as EMF requires.
    expect(doc._aws.Timestamp).toBeGreaterThanOrEqual(before);
    expect(doc._aws.Timestamp).toBeLessThanOrEqual(Date.now());
  });

  it("carries the given value under the metric's own name", () => {
    const doc = emitted(() => metric("RunCouldNotStart", 3));
    expect(doc.RunCouldNotStart).toBe(3);
    expect(doc._aws.CloudWatchMetrics[0].Metrics).toEqual([
      { Name: "RunCouldNotStart", Unit: "Count" },
    ]);
  });

  it("defaults the stage to local outside AWS", () => {
    expect(process.env.STAGE ?? "local").toBe(env.STAGE);
    const doc = emitted(() => metric("RunnerAuthRejected"));
    expect(doc.Stage).toBe(env.STAGE);
  });

  it("gives each extra dimension its own set, so the stage-wide number survives", () => {
    const doc = emitted(() =>
      metric("RunDurationSeconds", 42, {
        unit: "Seconds",
        dimensions: { DbtLine: "1.12", Outcome: "success" },
      }),
    );
    // [Stage] is what the alarms read; the pairs are what the dashboard breaks down by. DbtLine
    // and Outcome are never combined: that would be a metric per line per outcome.
    expect(doc._aws.CloudWatchMetrics[0].Dimensions).toEqual([
      ["Stage"],
      ["Stage", "DbtLine"],
      ["Stage", "Outcome"],
    ]);
    expect(doc._aws.CloudWatchMetrics[0].Metrics).toEqual([
      { Name: "RunDurationSeconds", Unit: "Seconds" },
    ]);
    expect(doc.DbtLine).toBe("1.12");
    expect(doc.Outcome).toBe("success");
    expect(doc.RunDurationSeconds).toBe(42);
  });

  it("drops an empty dimension instead of emitting a blank value", () => {
    const doc = emitted(() => metric("WebhookDelivery", 1, { dimensions: { Outcome: "" } }));
    expect(doc._aws.CloudWatchMetrics[0].Dimensions).toEqual([["Stage"]]);
    expect(doc.Outcome).toBeUndefined();
  });
});

describe("dbtLineOf", () => {
  it("keeps the minor line of an exact version", () => {
    expect(dbtLineOf("1.12.3")).toBe("1.12");
    expect(dbtLineOf("1.9.11")).toBe("1.9");
  });

  it("buckets anything the image does not ship, so a dimension cannot grow without bound", () => {
    // `runs.dbt_version` is null until a runner claims the run, and old rows carry values from
    // before the line list existed.
    expect(dbtLineOf(null)).toBe("unknown");
    expect(dbtLineOf("")).toBe("unknown");
    expect(dbtLineOf("1.8.2")).toBe("unknown");
    expect(dbtLineOf("workspace default")).toBe("unknown");
  });
});
