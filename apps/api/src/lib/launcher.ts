import { env } from "../env";
import { metric } from "./metrics";

/**
 * Starts runner tasks for queued runs. `RUNNER_LAUNCH=poll` (default, local dev) does nothing: a
 * long-lived `pnpm dev:runner` process polls the claim endpoint. `RUNNER_LAUNCH=ecs` runs one
 * Fargate task per queued run (the image runs `starfield_runner --once`: claim one run, execute, exit),
 * capped at RUNNER_MAX_CONCURRENT concurrent tasks. Failures are logged, never thrown: the scheduler
 * tick retries for runs that stay queued.
 */
export async function launchRunners(reason: string, wanted = 1): Promise<number> {
  if (env.RUNNER_LAUNCH !== "ecs" || wanted <= 0) return 0;
  if (!env.RUNNER_CLUSTER || !env.RUNNER_TASK_DEF || !env.RUNNER_SUBNETS) {
    console.error(
      "[launcher] RUNNER_LAUNCH=ecs needs RUNNER_CLUSTER, RUNNER_TASK_DEF, RUNNER_SUBNETS",
    );
    return 0;
  }
  try {
    const { ECSClient, ListTasksCommand, RunTaskCommand } = await import("@aws-sdk/client-ecs");
    client ??= new ECSClient({});
    const ecs = client;
    const active = await ecs.send(
      new ListTasksCommand({
        cluster: env.RUNNER_CLUSTER,
        family: env.RUNNER_TASK_DEF,
        desiredStatus: "RUNNING",
      }),
    );
    const running = active.taskArns?.length ?? 0;
    const count = Math.min(wanted, Math.max(0, env.RUNNER_MAX_CONCURRENT - running));
    if (count === 0) {
      console.info(`[launcher] ${running} runner task(s) already active; ${reason} waits`);
      return 0;
    }
    const out = await ecs.send(
      new RunTaskCommand({
        cluster: env.RUNNER_CLUSTER,
        taskDefinition: env.RUNNER_TASK_DEF,
        launchType: "FARGATE",
        count,
        startedBy: `starfield:${reason}`.slice(0, 36),
        networkConfiguration: {
          awsvpcConfiguration: {
            subnets: env.RUNNER_SUBNETS.split(",").filter(Boolean),
            securityGroups: env.RUNNER_SG ? [env.RUNNER_SG] : undefined,
            assignPublicIp: env.RUNNER_PUBLIC_IP === "true" ? "ENABLED" : "DISABLED",
          },
        },
      }),
    );
    for (const f of out.failures ?? []) console.error(`[launcher] ${f.reason}: ${f.detail ?? ""}`);
    const started = out.tasks?.length ?? 0;
    if (started) {
      metric("RunnerTasksLaunched", started);
      console.info(`[launcher] started ${started} runner task(s) for ${reason}`);
    }
    return started;
  } catch (e) {
    console.error("[launcher]", e instanceof Error ? e.message : e);
    return 0;
  }
}

// biome-ignore lint/suspicious/noExplicitAny: SDK type only exists after the lazy import.
let client: any = null;
