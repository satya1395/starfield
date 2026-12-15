import { and, asc, eq, inArray, max } from "drizzle-orm";
import { getDb, schema } from "../db";
import { clock } from "../lib/time";

/**
 * DEV ONLY. Advances queued/running runs through their steps with canned log lines so the
 * UI can be exercised before the real runner (step 6) exists. Replaced by the runner's
 * status callbacks; never enabled in production.
 */

const scripts: Record<string, string[]> = {
  clone: [
    "Cloning github.com/acme/analytics (branch main)",
    "Checked out a3f9c1e — fix: orders customer fk",
    "Step finished",
  ],
  deps: [
    "Running with dbt=1.9.2",
    "Installing dbt-labs/dbt_utils 1.3.0",
    "Installing calogica/dbt_expectations 0.10.4",
    "Installing dbt-labs/codegen 0.12.1",
    "Step finished",
  ],
  seed: [
    "Running with dbt=1.9.2",
    "1 of 3 OK loaded seed file analytics.country_codes ........ [INSERT 249 in 1.8s]",
    "2 of 3 OK loaded seed file analytics.fx_rates ............. [INSERT 1,204 in 1.6s]",
    "3 of 3 OK loaded seed file analytics.plan_tiers ........... [INSERT 6 in 1.3s]",
    "Done. PASS=3 WARN=0 ERROR=0 SKIP=0 TOTAL=3",
  ],
  run: [
    "Running with dbt=1.9.2",
    "Found 142 models, 322 data tests, 12 sources, 3 seeds, 618 macros",
    "Concurrency: 8 threads (target='prod')",
    "1 of 142 OK created sql view model staging.stg_customers .... [SUCCESS 1 in 1.02s]",
    "23 of 142 OK created sql table model marts.orders ........... [SUCCESS 1 in 31.8s]",
    "138 of 142 OK created sql incremental model marts.fct_orders  [INSERT 0 1 1,204 in 22.4s]",
    "Done. PASS=142 WARN=0 ERROR=0 SKIP=0 TOTAL=142",
  ],
  test: [
    "Running with dbt=1.9.2",
    "Found 142 models, 322 data tests, 12 sources, 3 seeds, 618 macros",
    "1 of 322 START test accepted_values_orders_status ................. [RUN]",
    "1 of 322 PASS accepted_values_orders_status ....................... [PASS in 0.81s]",
    "118 of 322 PASS not_null_orders_customer_id ...................... [PASS in 1.77s]",
    "119 of 322 PASS unique_stg_payments_payment_id ................... [PASS in 0.69s]",
    "Done. PASS=322 WARN=0 ERROR=0 SKIP=0 TOTAL=322",
  ],
  docs: ["Running with dbt=1.9.2", "Building catalog", "Catalog written to target/catalog.json"],
};
const scriptFor = (name: string) =>
  name.startsWith("Clone")
    ? "clone"
    : name.includes("deps")
      ? "deps"
      : name.includes("seed")
        ? "seed"
        : name.includes("test")
          ? "test"
          : name.includes("docs")
            ? "docs"
            : "run";
const subFor = (name: string) =>
  name.startsWith("Clone")
    ? "acme/analytics @ a3f9c1e"
    : name.includes("deps")
      ? "3 packages installed"
      : name.includes("seed")
        ? "3 seeds loaded"
        : name.includes("test")
          ? "322 tests · all passed"
          : name.includes("docs")
            ? "catalog.json written"
            : "142 models · 0 errors";
const secondsFor = (name: string) =>
  name.startsWith("Clone")
    ? 4
    : name.includes("deps")
      ? 12
      : name.includes("seed")
        ? 8
        : name.includes("test")
          ? 63
          : name.includes("docs")
            ? 9
            : 302;

async function tick() {
  const db = getDb();
  const active = await db
    .select()
    .from(schema.runs)
    .where(inArray(schema.runs.status, ["queued", "running"]));
  for (const run of active) {
    const steps = await db
      .select()
      .from(schema.runSteps)
      .where(eq(schema.runSteps.runId, run.id))
      .orderBy(asc(schema.runSteps.index));
    if (steps.length === 0) continue;
    let current = steps.find((s) => s.state === "run");
    if (!current) {
      const next = steps.find((s) => s.state === "pending");
      if (!next) {
        // Everything passed → finish the run.
        const seconds = steps.reduce((n, s) => n + s.seconds, 0);
        await db
          .update(schema.runs)
          .set({
            status: "succeeded",
            fixedOnRetry: run.retries > 0,
            result: "142 models · 322 tests",
            progressPct: null,
            progressLabel: null,
            finishedAt: new Date(),
            durationMs: seconds * 1000,
            updatedAt: new Date(),
          })
          .where(eq(schema.runs.id, run.id));
        continue;
      }
      await db
        .update(schema.runSteps)
        .set({ state: "run", sub: "Running…", progress: 0 })
        .where(eq(schema.runSteps.id, next.id));
      await db
        .update(schema.runs)
        .set({
          status: "running",
          progressPct: Math.round(((next.index - 1) / steps.length) * 100),
          progressLabel: `step ${next.index} of ${steps.length} · ${next.name}`,
          result: `step ${next.index} of ${steps.length}`,
          updatedAt: new Date(),
        })
        .where(eq(schema.runs.id, run.id));
      current = { ...next, state: "run" };
    }
    const script = scripts[scriptFor(current.name)] ?? scripts.run ?? [];
    const [agg] = await db
      .select({ n: max(schema.runLogs.n) })
      .from(schema.runLogs)
      .where(and(eq(schema.runLogs.runId, run.id), eq(schema.runLogs.step, current.index)));
    const next = (agg?.n ?? 0) + 1;
    if (next <= script.length) {
      await db.insert(schema.runLogs).values({
        workspaceId: run.workspaceId,
        runId: run.id,
        step: current.index,
        n: next,
        ts: clock(new Date()),
        level: "INFO",
        msg: script[next - 1] ?? "",
      });
      await db
        .update(schema.runSteps)
        .set({ progress: Math.round((next / script.length) * 100) })
        .where(eq(schema.runSteps.id, current.id));
    } else {
      await db
        .update(schema.runSteps)
        .set({
          state: "pass",
          sub: subFor(current.name),
          progress: null,
          seconds: secondsFor(current.name),
        })
        .where(eq(schema.runSteps.id, current.id));
    }
  }
}

export function startRunSimulator() {
  // Ticks never overlap: a remote database (Neon) can take longer than the interval.
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    tick()
      .catch((e) => console.error("[simulator]", e))
      .finally(() => {
        busy = false;
      });
  }, 450);
  timer.unref();
  console.log("[simulator] dev run simulator on (RUN_SIMULATOR=false to disable)");
  return () => clearInterval(timer);
}
