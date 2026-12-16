/**
 * The scheduler's clock. EventBridge Scheduler invokes this once a minute; it does one
 * thing: POST the API's internal tick route over the private Cloud Map name, inside the VPC.
 *
 * Deliberately dependency-free (global `fetch`, no AWS SDK call): on NAT-less stages a Lambda ENI
 * has no route to any AWS API, so anything it needs has to arrive as an environment variable.
 *
 * Any non-2xx or a timeout throws, which is what the `SchedulerTickErrors` alarm watches. Nothing
 * is retried here — the next minute is the retry, and the tick is advisory-locked, so a slow tick
 * and the next invocation overlapping is safe.
 */
const TIMEOUT_MS = Number(process.env.TICK_TIMEOUT_MS ?? "45000");

export const handler = async () => {
  const url = `${process.env.API_BASE}/api/internal/scheduler/tick`;
  const started = Date.now();
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.SCHEDULER_TOKEN ?? ""}`,
      "content-type": "application/json",
    },
    body: "{}",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await response.text();
  const ms = Date.now() - started;
  if (!response.ok) throw new Error(`tick ${response.status} after ${ms}ms: ${body.slice(0, 500)}`);
  // `ran: false` is normal: the other API task held the advisory lock this minute.
  console.log(`tick ok in ${ms}ms: ${body.slice(0, 200)}`);
  return JSON.parse(body || "{}");
};
