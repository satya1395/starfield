import { CfnOutput, Duration, Stack, type StackProps } from "aws-cdk-lib";
import { Dashboard, GraphWidget, Metric } from "aws-cdk-lib/aws-cloudwatch";
import { HttpCodeElb, HttpCodeTarget } from "aws-cdk-lib/aws-elasticloadbalancingv2";
import type { Topic } from "aws-cdk-lib/aws-sns";
import type { Construct } from "constructs";
import { METRICS_NAMESPACE, StageAlarms } from "./alarms";
import type { ApiStack } from "./api-stack";
import type { StageConfig } from "./config";

/**
 * Everything that watches one stage: the alerts topic, the metric filters and alarms
 * ([`StageAlarms`](./alarms.ts)) and a dashboard. Subscribe an address with
 * `-c alertEmail=…`; what each alarm means is in docs/OPERATIONS.md "Observability".
 */
export class ObservabilityStack extends Stack {
  readonly topic: Topic;

  constructor(scope: Construct, id: string, cfg: StageConfig, api: ApiStack, props?: StackProps) {
    super(scope, id, props);
    const alarms = new StageAlarms(this, "StageAlarms", cfg, api);
    this.topic = alarms.topic;

    const period = Duration.minutes(5);
    const target5xx = api.alb.metrics.httpCodeTarget(HttpCodeTarget.TARGET_5XX_COUNT, { period });
    const elb5xx = api.alb.metrics.httpCodeElb(HttpCodeElb.ELB_5XX_COUNT, { period });
    const latency = api.alb.metrics.targetResponseTime({ period, statistic: "p99" });
    const requests = api.alb.metrics.requestCount({ period });
    const cpu = api.service.metricCpuUtilization({ period });
    const memory = api.service.metricMemoryUtilization({ period });

    const app = (metricName: string, statistic: string, dims?: Record<string, string>) =>
      new Metric({
        namespace: METRICS_NAMESPACE,
        metricName,
        statistic,
        period,
        dimensionsMap: { Stage: cfg.stage, ...dims },
      });

    new Dashboard(this, "Dashboard", {
      dashboardName: `starfield-${cfg.stage}`,
      widgets: [
        [
          new GraphWidget({ title: "Requests", left: [requests], width: 8 }),
          new GraphWidget({
            title: "5xx / slow / 402 / 401",
            left: [
              target5xx,
              elb5xx,
              alarms.logMetrics.LogSlowRequests,
              alarms.logMetrics.Log402,
              alarms.logMetrics.Log401,
            ],
            width: 8,
          }),
          new GraphWidget({ title: "p99 latency (s)", left: [latency], width: 8 }),
        ],
        [
          new GraphWidget({ title: "API CPU %", left: [cpu], width: 8 }),
          new GraphWidget({ title: "API memory %", left: [memory], width: 8 }),
          new GraphWidget({
            title: "Neon connection errors",
            left: [alarms.logMetrics.NeonConnectionErrors],
            width: 8,
          }),
        ],
        [
          new GraphWidget({
            title: "Queue",
            left: [app("QueuedRuns", "Maximum"), app("OldestQueuedRunAgeSeconds", "Maximum")],
            width: 8,
          }),
          new GraphWidget({
            title: "Runner tasks launched",
            left: [app("RunnerTasksLaunched", "Sum")],
            width: 8,
          }),
          new GraphWidget({
            title: "Run duration by dbt line (s)",
            left: ["1.9", "1.10", "1.11", "1.12"].map((line) =>
              app("RunDurationSeconds", "p90", { DbtLine: line }),
            ),
            width: 8,
          }),
        ],
        [
          new GraphWidget({
            title: "Runs created",
            left: [
              app("RunsCreated", "Sum", { Kind: "ci" }),
              app("RunsCreated", "Sum", { Kind: "merge" }),
              app("ScheduledRunSucceeded", "Sum"),
            ],
            width: 8,
          }),
          new GraphWidget({
            title: "Webhook deliveries",
            left: ["ok", "ignored", "rejected", "error"].map((outcome) =>
              app("WebhookDelivery", "Sum", { Outcome: outcome }),
            ),
            width: 8,
          }),
          new GraphWidget({
            title: "Connection tests / GitHub budget",
            left: [
              app("ConnectionTest", "Sum", { Outcome: "ok" }),
              app("ConnectionTest", "Sum", { Outcome: "fail" }),
            ],
            right: [app("GithubRateLimitRemaining", "Minimum")],
            width: 8,
          }),
        ],
      ],
    });
    new CfnOutput(this, "AlertsTopicArn", { value: this.topic.topicArn });
  }
}
