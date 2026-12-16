import { Duration } from "aws-cdk-lib";
import {
  Alarm,
  ComparisonOperator,
  type IMetric,
  MathExpression,
  Metric,
  TreatMissingData,
} from "aws-cdk-lib/aws-cloudwatch";
import { SnsAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import { HttpCodeElb, HttpCodeTarget } from "aws-cdk-lib/aws-elasticloadbalancingv2";
import { EventField, Rule, RuleTargetInput } from "aws-cdk-lib/aws-events";
import { SnsTopic } from "aws-cdk-lib/aws-events-targets";
import { FilterPattern, MetricFilter } from "aws-cdk-lib/aws-logs";
import { Topic } from "aws-cdk-lib/aws-sns";
import { EmailSubscription } from "aws-cdk-lib/aws-sns-subscriptions";
import { Construct } from "constructs";
import type { ApiStack } from "./api-stack";
import { runnerFamily } from "./api-stack";
import type { StageConfig } from "./config";

/** Where every alarm description sends the operator. */
const RUNBOOK = "docs/OPERATIONS.md#observability";
/** The API's own metrics, and the log metric filters, share one namespace (apps/api/src/lib/metrics.ts). */
export const METRICS_NAMESPACE = "starfield";

/** Metric filters on the JSON request log; the names are what the dashboard and alarms read. */
export const logMetricNames = [
  "Log5xx",
  "LogSlowRequests",
  "Log402",
  "Log401",
  "NeonConnectionErrors",
] as const;
export type LogMetricName = (typeof logMetricNames)[number];

/**
 * Everything that can wake somebody up for one stage: the alerts topic, the metric
 * filters on the API request log, eight alarms and two EventBridge rules.
 *
 * Eight alarms is deliberate. Each one is a different first thing to look at, and every extra
 * alarm on the same symptom only adds a second page for one incident. Thresholds are set where a
 * user would already have noticed, not where a graph looks unusual.
 *
 * Runner task failures are an EventBridge rule, not an alarm. ECS publishes no per-task exit-code
 * metric, so the alternatives were a rule that writes a metric an alarm then reads, or an alarm on
 * the gap between `RunnerTasksLaunched` and finished runs — which fires late and is wrong whenever
 * one task legitimately claims nothing. The task-state-change event already carries the exit code
 * and the stopped reason, so the rule sends it straight to the topic: no metric to keep, and the
 * message says which task and why.
 */
export class StageAlarms extends Construct {
  readonly topic: Topic;
  readonly alarmNames: string[] = [];
  /** The five metric filters, by metric name, for the dashboard. */
  readonly logMetrics: Record<LogMetricName, Metric>;

  constructor(scope: Construct, id: string, cfg: StageConfig, api: ApiStack) {
    super(scope, id);
    const stage = cfg.stage;

    this.topic = new Topic(this, "Alerts", {
      topicName: `starfield-${stage}-alerts`,
      displayName: `starfield ${stage} alerts`,
    });
    // `-c alertEmail=ops@example.com`. Left out, the topic exists with no subscription: adding one
    // later is a console click or a re-synth, and a wrong address here is a confirmation email
    // nobody can retract.
    const alertEmail = this.node.tryGetContext("alertEmail") as string | undefined;
    if (alertEmail) this.topic.addSubscription(new EmailSubscription(alertEmail));
    const action = new SnsAction(this.topic);

    // --- metric filters on the JSON request log (apps/api/src/lib/requestLog.ts) -------------
    // `stage` is a field of every line, so one filter per stage still gives a Stage dimension.
    const filter = (name: LogMetricName, pattern: string, value = "1"): Metric => {
      // `Filter` prefix: the NeonConnectionErrors alarm below is a construct of the same name.
      new MetricFilter(this, `Filter${name}`, {
        logGroup: api.logGroup,
        filterPattern: FilterPattern.literal(pattern),
        metricNamespace: METRICS_NAMESPACE,
        metricName: name,
        metricValue: value,
        dimensions: { Stage: "$.stage" },
      });
      return new Metric({
        namespace: METRICS_NAMESPACE,
        metricName: name,
        dimensionsMap: { Stage: stage },
        statistic: "Sum",
        period: Duration.minutes(5),
      });
    };
    this.logMetrics = {
      Log5xx: filter("Log5xx", "{ $.status >= 500 }"),
      LogSlowRequests: filter("LogSlowRequests", "{ $.ms > 2000 }"),
      Log402: filter("Log402", "{ $.status = 402 }"),
      Log401: filter("Log401", "{ $.status = 401 }"),
      // The `error` field is the driver's own message (node-postgres, packages/db/src/index.ts):
      // a dropped Neon connection, a pool that could not open one, or Neon out of slots.
      NeonConnectionErrors: filter(
        "NeonConnectionErrors",
        '{ ($.error = "*onnection terminated*") || ($.error = "*ECONNRESET*") || ' +
          '($.error = "*timeout exceeded when trying to connect*") || ' +
          '($.error = "*remaining connection slots*") || ($.error = "*too many connections*") }',
      ),
    };

    // --- the alarms --------------------------------------------------------------------------
    const alarm = (
      name: string,
      metric: IMetric,
      opts: {
        threshold: number;
        description: string;
        op?: ComparisonOperator;
        periods?: number;
        missing?: TreatMissingData;
      },
    ) => {
      const a = new Alarm(this, name, {
        metric,
        threshold: opts.threshold,
        evaluationPeriods: opts.periods ?? 2,
        comparisonOperator: opts.op ?? ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: opts.missing ?? TreatMissingData.NOT_BREACHING,
        alarmName: `starfield-${stage}-${name}`,
        alarmDescription: `${opts.description} Runbook: ${RUNBOOK}`,
      });
      a.addAlarmAction(action);
      a.addOkAction(action);
      this.alarmNames.push(a.alarmName);
      return a;
    };

    const period = Duration.minutes(5);
    const target5xx = api.alb.metrics.httpCodeTarget(HttpCodeTarget.TARGET_5XX_COUNT, { period });
    const elb5xx = api.alb.metrics.httpCodeElb(HttpCodeElb.ELB_5XX_COUNT, { period });
    const requests = api.alb.metrics.requestCount({ period });

    alarm(
      "Api5xxRate",
      new MathExpression({
        expression: "100 * (target5xx + elb5xx) / requests",
        usingMetrics: { target5xx, elb5xx, requests },
        label: "5xx % of requests",
        period,
      }),
      {
        threshold: 2,
        periods: 1,
        description:
          "More than 2% of API requests failed over 5 minutes. Check the API log group " +
          "/starfield/<stage>/api for the `error` field on 5xx lines, then whether a deploy is " +
          "in progress (the deploy alarms roll it back on their own).",
      },
    );

    alarm("ApiLatencyP99", api.alb.metrics.targetResponseTime({ period, statistic: "p99" }), {
      threshold: 3,
      description:
        "The slowest 1% of API requests took over 3 s for 10 minutes. Check LogSlowRequests " +
        "for which paths, then Container Insights CPU on the API service and the Neon " +
        "dashboard — a saturated database shows here first.",
    });

    alarm("ApiCpuHigh", api.service.metricCpuUtilization({ period }), {
      threshold: 85,
      description:
        "API tasks over 85% CPU for 10 minutes. Check request volume on the dashboard; if it is " +
        "real load, raise apiCount/apiCpu for the stage in infra/cdk/lib/config.ts.",
    });

    const appMetric = (
      metricName: string,
      statistic: string,
      p = period,
      dims?: [string, string],
    ) =>
      new Metric({
        namespace: METRICS_NAMESPACE,
        metricName,
        statistic,
        period: p,
        dimensionsMap: { Stage: stage, ...(dims ? { [dims[0]]: dims[1] } : {}) },
      });

    alarm("OldestQueuedRun", appMetric("OldestQueuedRunAgeSeconds", "Maximum"), {
      threshold: 300,
      description:
        "A run has been queued for over 5 minutes. Check whether runner tasks are starting " +
        "(RunnerTasksLaunched, and stopped tasks in the ECS cluster) and whether the stage is at " +
        "RUNNER_MAX_CONCURRENT; a run nothing can claim is failed by the sweep after 3 attempts.",
    });

    alarm("NoScheduledRunSuccess", appMetric("ScheduledRunSucceeded", "Sum", Duration.hours(12)), {
      threshold: 1,
      periods: 1,
      op: ComparisonOperator.LESS_THAN_THRESHOLD,
      // No data is the failure this alarm is for: a scheduler that stopped ticking emits nothing.
      missing: TreatMissingData.BREACHING,
      description:
        "No scheduled run has succeeded in 12 hours. Check that one API task holds the " +
        "scheduler advisory lock (the `[scheduler] on` line), then whether every job is paused " +
        "or every workspace is out of trial minutes. On a quiet stage this can be true and fine.",
    });

    alarm(
      "WebhookFailures",
      appMetric("WebhookDelivery", "Sum", Duration.minutes(15), ["Outcome", "error"]),
      {
        threshold: 0,
        periods: 1,
        description:
          "A GitHub webhook delivery threw in the last 15 minutes. Check the API log for the " +
          "delivery's 5xx line, then the App's Advanced tab on GitHub for the redelivery button. " +
          "Rejected signatures are counted separately and do not fire this.",
      },
    );

    // The scheduler's clock is a Lambda now. A throw there means no tick happened that
    // minute — nothing enqueues, nothing sweeps — and it is invisible in the API's own metrics.
    alarm("SchedulerTickErrors", api.schedulerTick.metricErrors({ period, statistic: "Sum" }), {
      threshold: 2,
      periods: 1,
      description:
        "The EventBridge scheduler tick Lambda failed more than twice in 5 minutes, so the " +
        "scheduler is not ticking. Check /aws/lambda/starfield-<stage>-scheduler-tick for the " +
        "status it got back (401 = the API and the schedule disagree about the token; a timeout " +
        "= the API service is not answering on the internal name). Rollback: set " +
        "SCHEDULER_IN_PROCESS=true on the API task.",
    });

    alarm("NeonConnectionErrors", this.logMetrics.NeonConnectionErrors, {
      threshold: 0,
      periods: 1,
      description:
        "The API could not talk to Postgres in the last 5 minutes. Check the Neon dashboard for " +
        "the branch's compute and connection count; a suspended compute and an exhausted pool " +
        "both land here.",
    });

    // --- events that are not alarms ------------------------------------------------------------
    new Rule(this, "RunnerTaskFailed", {
      description: `starfield ${stage}: runner tasks that stopped with a non-zero exit code`,
      eventPattern: {
        source: ["aws.ecs"],
        detailType: ["ECS Task State Change"],
        detail: {
          clusterArn: [api.cluster.clusterArn],
          lastStatus: ["STOPPED"],
          group: [`family:${runnerFamily(stage)}`],
          containers: { exitCode: [{ "anything-but": [0] }] },
        },
      },
      targets: [
        new SnsTopic(this.topic, {
          message: RuleTargetInput.fromText(
            `starfield ${stage}: runner task ${EventField.fromPath("$.detail.taskArn")} stopped: ` +
              `${EventField.fromPath("$.detail.stoppedReason")}. Runbook: ${RUNBOOK}`,
          ),
        }),
      ],
    });

    // The deploy alarms (api-stack.ts) cannot name this topic without a stack cycle; their state
    // changes, in and out of ALARM, come here by name instead.
    new Rule(this, "DeployAlarmsToTopic", {
      description: `starfield ${stage}: deploy alarm state changes to the alerts topic`,
      eventPattern: {
        source: ["aws.cloudwatch"],
        detailType: ["CloudWatch Alarm State Change"],
        detail: { alarmName: [...api.deployAlarmNames] },
      },
      targets: [
        new SnsTopic(this.topic, {
          message: RuleTargetInput.fromText(
            `starfield ${stage}: ${EventField.fromPath("$.detail.alarmName")} is ${EventField.fromPath("$.detail.state.value")}: ${EventField.fromPath("$.detail.state.reason")}. Runbook: ${RUNBOOK}`,
          ),
        }),
      ],
    });
  }
}
