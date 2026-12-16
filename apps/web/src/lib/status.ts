import type { MetricHealthState, RunStatus, StepState } from "@starfield/contracts";
import type { Status } from "@starfield/ui";

export const runStatus: Record<RunStatus, Status> = {
  queued: "neutral",
  running: "running",
  succeeded: "ok",
  warning: "warn",
  failed: "err",
  cancelled: "neutral",
};

export const runLabel: Record<RunStatus, string> = {
  queued: "Queued",
  running: "Running",
  succeeded: "Succeeded",
  warning: "Warning",
  failed: "Failed",
  cancelled: "Cancelled",
};

export const stepStatus: Record<StepState, Status> = {
  pass: "ok",
  fail: "err",
  run: "running",
  skip: "neutral",
  pending: "neutral",
  cancel: "neutral",
};

/** A metric's health: only Broken is an error; the three in between are warnings of different kinds. */
export const metricStatus: Record<MetricHealthState, Status> = {
  healthy: "ok",
  test_warning: "warn",
  failed_test: "warn",
  old_data: "warn",
  broken: "err",
};

export const metricLabel: Record<MetricHealthState, string> = {
  healthy: "Healthy",
  test_warning: "Test warning",
  failed_test: "Failed test",
  old_data: "Old data",
  broken: "Broken",
};
