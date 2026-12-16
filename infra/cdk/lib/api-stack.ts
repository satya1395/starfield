import { resolve } from "node:path";
import {
  ArnFormat,
  CfnOutput,
  Duration,
  Fn,
  RemovalPolicy,
  Stack,
  type StackProps,
} from "aws-cdk-lib";
import { Certificate, CertificateValidation } from "aws-cdk-lib/aws-certificatemanager";
import {
  Alarm,
  ComparisonOperator,
  type IMetric,
  Metric,
  Stats,
  TreatMissingData,
} from "aws-cdk-lib/aws-cloudwatch";
import { Peer, Port, SecurityGroup, type SubnetSelection, type Vpc } from "aws-cdk-lib/aws-ec2";
import { Platform } from "aws-cdk-lib/aws-ecr-assets";
import {
  AlarmBehavior,
  Cluster,
  ContainerInsights,
  Secret as EcsSecret,
  FargateService,
  FargateTaskDefinition,
  LogDrivers,
} from "aws-cdk-lib/aws-ecs";
import {
  ApplicationLoadBalancer,
  ApplicationProtocol,
  HttpCodeTarget,
  ListenerAction,
  ListenerCondition,
} from "aws-cdk-lib/aws-elasticloadbalancingv2";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { Code, Function as LambdaFunction, Runtime } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { ARecord, type IHostedZone, RecordTarget } from "aws-cdk-lib/aws-route53";
import { LoadBalancerTarget } from "aws-cdk-lib/aws-route53-targets";
import { Schedule, ScheduleExpression } from "aws-cdk-lib/aws-scheduler";
import { LambdaInvoke } from "aws-cdk-lib/aws-scheduler-targets";
import { DnsRecordType } from "aws-cdk-lib/aws-servicediscovery";
import {
  AwsCustomResource,
  AwsCustomResourcePolicy,
  PhysicalResourceId,
} from "aws-cdk-lib/custom-resources";
import type { Construct } from "constructs";
import { apiDomain, type StageConfig } from "./config";
import type { DataStack } from "./data-stack";
import { stageImage } from "./ecr-stack";
import { VPC_CIDR } from "./network-stack";
import { APP_SECRET_KEYS, type SecretsStack } from "./secrets-stack";

export interface ApiStackProps extends StackProps {
  vpc: Vpc;
  /** Subnets for API and runner tasks (private with NAT, or public for NAT-less stages). */
  appSubnets: SubnetSelection;
  data: DataStack;
  secrets: SecretsStack;
  /** Route 53 subzone; present only when a domain is configured. */
  zone?: IHostedZone;
}

/** Task definition family for runner tasks; the runner stack registers it, the API launches it. */
export const runnerFamily = (stage: string) => `starfield-${stage}-runner`;
/** [task role, execution role] names the runner stack creates and the API may pass to ECS. */
export const runnerRoleNames = (stage: string) => [
  `starfield-${stage}-runner-task`,
  `starfield-${stage}-runner-exec`,
];

/**
 * What a healthy API deployment looks like (docs/RELEASES.md rule 3): ALB target 5xx plus
 * the API's own EMF metrics (apps/api/src/lib/metrics.ts). Any of them in ALARM during a
 * deployment rolls the service back to its last completed task definition.
 */
export const deployAlarmMetrics = [
  "Target5xx",
  "RunnerClaimFailed",
  "RunCouldNotStart",
  "RunnerAuthRejected",
] as const;
export type DeployAlarmMetric = (typeof deployAlarmMetrics)[number];
/** Deterministic alarm names: the service lists them, observability routes their state changes. */
export const deployAlarmName = (stage: string, metric: DeployAlarmMetric) =>
  `starfield-${stage}-${metric}`;

/**
 * The Hono API on Fargate behind an internet-facing ALB. Two gates, both needed: the security group
 * admits only CloudFront's `com.amazonaws.global.cloudfront.origin-facing` prefix list (plus the VPC
 * itself, for debugging), and the listener forwards only requests carrying `x-origin-verify`.
 * Everything else is a 403 at the load balancer, or never reaches it at all. Runner tasks reach the
 * service privately through Cloud Map (`api.starfield-<stage>.local:8787`), never via the ALB.
 * With a domain configured the ALB terminates TLS with an ACM certificate and gets a Route 53
 * alias; without one it serves plain HTTP to CloudFront (dev only).
 */
export class ApiStack extends Stack {
  readonly cluster: Cluster;
  readonly service: FargateService;
  readonly alb: ApplicationLoadBalancer;
  readonly runnerSecurityGroup: SecurityGroup;
  /** `/starfield/<stage>/api`: the JSON request log the observability stack puts metric filters on. */
  readonly logGroup: LogGroup;
  /** Value CloudFront must send in `x-origin-verify`. */
  readonly originVerify: string;
  /** Hostname CloudFront uses as the API origin (custom domain or raw ALB DNS). */
  readonly originDomain: string;
  readonly originHttps: boolean;
  /** Private DNS name runner tasks use. */
  readonly internalApiBase: string;
  /** Managed prefix list id for CloudFront's origin-facing ranges, resolved at deploy time. */
  readonly cloudFrontPrefixListId: string;
  /** Lambda EventBridge Scheduler invokes once a minute; the alarms construct watches its errors. */
  readonly schedulerTick: LambdaFunction;
  /** Alarms that roll a deployment of the service back; names from `deployAlarmName`. */
  readonly deployAlarms: Alarm[];
  readonly deployAlarmNames: string[];

  constructor(scope: Construct, id: string, cfg: StageConfig, props: ApiStackProps) {
    super(scope, id, props);
    const { vpc, data, secrets } = props;
    const prod = cfg.production;
    // Stack GUID: stable, not guessable, and available without a Secrets Manager dynamic reference.
    this.originVerify = Fn.select(2, Fn.split("/", this.stackId));

    // One cluster for API and runner tasks, so Container Insights here covers both.
    // ENABLED is the per-task CPU/memory/network set; ENHANCED adds per-container detail at
    // roughly ten times the price and nothing the stage alarms read.
    this.cluster = new Cluster(this, "Cluster", {
      vpc,
      containerInsightsV2: ContainerInsights.ENABLED,
    });
    const namespace = this.cluster.addDefaultCloudMapNamespace({
      name: `starfield-${cfg.stage}.local`,
      useForServiceConnect: false,
    });
    this.internalApiBase = `http://api.${namespace.namespaceName}:8787`;

    this.runnerSecurityGroup = new SecurityGroup(this, "RunnerSg", {
      vpc,
      description: "starfield runner tasks (egress only)",
      allowAllOutbound: true,
    });

    this.logGroup = new LogGroup(this, "Logs", {
      logGroupName: `/starfield/${cfg.stage}/api`,
      retention: prod ? RetentionDays.SIX_MONTHS : RetentionDays.ONE_MONTH,
      // Dev stacks may be torn down and recreated; a retained group would block the recreate.
      removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    });

    const task = new FargateTaskDefinition(this, "Task", {
      cpu: cfg.apiCpu,
      memoryLimitMiB: cfg.apiMemory,
    });
    const appSecrets: Record<string, EcsSecret> = {};
    for (const k of APP_SECRET_KEYS)
      appSecrets[k] = EcsSecret.fromSecretsManager(secrets.appSecret, k);
    const dbSecrets: Record<string, EcsSecret> = data.database?.secret
      ? {
          DB_HOST: EcsSecret.fromSecretsManager(data.database.secret, "host"),
          DB_PORT: EcsSecret.fromSecretsManager(data.database.secret, "port"),
          DB_NAME: EcsSecret.fromSecretsManager(data.database.secret, "dbname"),
          DB_USER: EcsSecret.fromSecretsManager(data.database.secret, "username"),
          DB_PASSWORD: EcsSecret.fromSecretsManager(data.database.secret, "password"),
        }
      : {};
    const appSubnets = vpc.selectSubnets(props.appSubnets);
    const publicTasks = !cfg.natGateway;
    task.addContainer("api", {
      // By digest from the shared ECR repository when `-c imageDigest.api=` is given.
      image: stageImage(this, "api", {
        directory: resolve(import.meta.dirname, "../../.."),
        file: "apps/api/Dockerfile",
        platform: Platform.LINUX_AMD64,
        // Staged into cdk.out before Docker applies .dockerignore: keep docs, agent state and
        // private keys out of the staging copy too, not only out of the image.
        exclude: [
          "**/node_modules",
          "**/dist",
          "**/cdk.out*",
          // Build caches and sites that are not part of either image (the docs site's .next
          // cache alone is 1.5 GB and was copied into every synth).
          "**/.next",
          "**/.turbo",
          ".artifacts",
          "**/.venv",
          "docs",
          ".claude",
          "secrets",
          "**/*.pem",
        ],
      }),
      portMappings: [{ containerPort: 8787 }],
      logging: LogDrivers.awsLogs({ logGroup: this.logGroup, streamPrefix: "api" }),
      environment: {
        NODE_ENV: "production",
        STAGE: cfg.stage,
        API_PORT: "8787",
        // Password-less seeded login is never exposed on a public URL; WorkOS is the login.
        AUTH_DEV_LOGIN: cfg.devLogin ? "true" : "false",
        SCHEDULER: "true",
        // The tick comes from EventBridge Scheduler on every AWS stage; the in-process
        // timer would be a second, unsynchronised clock. "true" here is the rollback.
        SCHEDULER_IN_PROCESS: "false",
        SECRETS_PREFIX: `starfield/${cfg.stage}`,
        ARTIFACTS_BUCKET: data.artifacts.bucketName,
        RUNNER_LAUNCH: "ecs",
        RUNNER_CLUSTER: this.cluster.clusterName,
        RUNNER_TASK_DEF: runnerFamily(cfg.stage),
        RUNNER_SUBNETS: Fn.join(",", appSubnets.subnetIds),
        RUNNER_SG: this.runnerSecurityGroup.securityGroupId,
        RUNNER_PUBLIC_IP: publicTasks ? "true" : "false",
        RUNNER_MAX_CONCURRENT: String(cfg.runner.maxConcurrent),
      },
      secrets: {
        ...appSecrets,
        ...dbSecrets,
        SESSION_SECRET: EcsSecret.fromSecretsManager(secrets.sessionSecret),
        RUNNER_TOKEN: EcsSecret.fromSecretsManager(secrets.runnerToken),
        SCHEDULER_TOKEN: EcsSecret.fromSecretsManager(secrets.schedulerToken),
      },
    });

    // Least privilege for the API task.
    data.artifacts.grantReadWrite(task.taskRole);
    data.key.grantEncryptDecrypt(task.taskRole);
    task.taskRole.addToPrincipalPolicy(
      new PolicyStatement({
        actions: [
          "secretsmanager:GetSecretValue",
          "secretsmanager:CreateSecret",
          "secretsmanager:PutSecretValue",
          "secretsmanager:TagResource",
        ],
        resources: [
          this.formatArn({
            service: "secretsmanager",
            resource: "secret",
            resourceName: `starfield/${cfg.stage}/*`,
            arnFormat: ArnFormat.COLON_RESOURCE_NAME,
          }),
        ],
      }),
    );
    // A credential change writes a new secret and deletes the one it replaced. Deletion is limited
    // to warehouse and channel credentials, so the stage's own app secret can never be removed.
    task.taskRole.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["secretsmanager:DeleteSecret"],
        resources: ["connection", "channel"].map((kind) =>
          this.formatArn({
            service: "secretsmanager",
            resource: "secret",
            resourceName: `starfield/${cfg.stage}/*/${kind}-*`,
            arnFormat: ArnFormat.COLON_RESOURCE_NAME,
          }),
        ),
      }),
    );
    task.taskRole.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["ecs:RunTask", "ecs:ListTasks", "ecs:DescribeTasks"],
        resources: ["*"],
        conditions: { ArnEquals: { "ecs:cluster": this.cluster.clusterArn } },
      }),
    );
    task.taskRole.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["iam:PassRole"],
        // Deterministic names (see runner-stack.ts) avoid an api ↔ runner stack cycle.
        resources: runnerRoleNames(cfg.stage).map((name) =>
          this.formatArn({ service: "iam", region: "", resource: "role", resourceName: name }),
        ),
        conditions: { StringEquals: { "iam:PassedToService": "ecs-tasks.amazonaws.com" } },
      }),
    );
    task.taskRole.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["ses:SendEmail"],
        resources: [
          this.formatArn({ service: "ses", resource: "identity", resourceName: "*" }),
          this.formatArn({ service: "ses", resource: "configuration-set", resourceName: "*" }),
        ],
      }),
    );

    const serviceSg = new SecurityGroup(this, "ServiceSg", { vpc, allowAllOutbound: true });
    const securityGroups = [serviceSg];
    this.deployAlarmNames = deployAlarmMetrics.map((m) => deployAlarmName(cfg.stage, m));
    this.service = new FargateService(this, "Service", {
      cluster: this.cluster,
      taskDefinition: task,
      desiredCount: cfg.apiDesiredCount,
      vpcSubnets: appSubnets,
      assignPublicIp: publicTasks,
      securityGroups,
      // Failed health checks roll back (circuit breaker); so does any deploy alarm (below).
      circuitBreaker: { rollback: true },
      // Plain strings, not the alarms' tokens (CDK warns those can form cycles); the alarms are
      // created in this stack and the service depends on them, so they exist before it deploys.
      deploymentAlarms: {
        alarmNames: this.deployAlarmNames,
        behavior: AlarmBehavior.ROLLBACK_ON_ALARM,
      },
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      healthCheckGracePeriod: Duration.seconds(60),
      cloudMapOptions: {
        name: "api",
        dnsRecordType: DnsRecordType.A,
        dnsTtl: Duration.seconds(10),
      },
    });
    // Runner tasks talk to the API inside the VPC only.
    serviceSg.connections.allowFrom(this.runnerSecurityGroup, Port.tcp(8787), "runner tasks");

    // --- the scheduler's clock -------------------------------------------------------
    // EventBridge Scheduler cannot reach this API on its own: the ALB admits only CloudFront's
    // prefix list and the VPC, and the service answers on a private Cloud Map name. So the
    // schedule invokes a Lambda inside the VPC and the Lambda POSTs the same internal base the
    // runner uses. One minute is the finest rate EventBridge Scheduler offers (`rate(30 seconds)`
    // is rejected) and one invocation calls `tick` once: the tick is advisory-locked, LEASE_MS
    // (120 s) still spans two ticks and the launch grace is three minutes, so the only thing that
    // changes is that a cron job can fire up to 60 s late instead of up to 30 s. Calling tick
    // twice per invocation to keep the old cadence would double the blast radius of one bad
    // minute for a granularity nothing promises; if it is ever wanted it belongs in the Lambda.
    const tickSg = new SecurityGroup(this, "SchedulerTickSg", {
      vpc,
      description: "starfield scheduler tick lambda",
      allowAllOutbound: true,
    });
    this.schedulerTick = new LambdaFunction(this, "SchedulerTick", {
      functionName: `starfield-${cfg.stage}-scheduler-tick`,
      runtime: Runtime.NODEJS_22_X,
      handler: "index.handler",
      code: Code.fromAsset(resolve(import.meta.dirname, "../lambda/scheduler-tick")),
      // Under the schedule's minute, so a wedged tick cannot pile invocations up.
      timeout: Duration.seconds(50),
      memorySize: 128,
      vpc,
      vpcSubnets: props.appSubnets,
      // On NAT-less stages those subnets are the public ones, where a Lambda ENI gets no route to
      // the internet. CDK refuses that by default; here it is the point: this function talks to
      // one private name inside the VPC and to nothing else.
      allowPublicSubnet: true,
      securityGroups: [tickSg],
      logGroup: new LogGroup(this, "SchedulerTickLogs", {
        logGroupName: `/aws/lambda/starfield-${cfg.stage}-scheduler-tick`,
        retention: prod ? RetentionDays.THREE_MONTHS : RetentionDays.ONE_MONTH,
        removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      }),
      environment: {
        API_BASE: this.internalApiBase,
        // Resolved by CloudFormation at deploy time, not by the function: a Lambda ENI on a
        // NAT-less stage (dev) has no route to Secrets Manager, so reading the secret at runtime
        // would simply hang. The value therefore lives in the function's configuration
        // (encrypted at rest), and rotating the secret means redeploying this stack.
        SCHEDULER_TOKEN: secrets.schedulerToken.secretValue.unsafeUnwrap(),
        TICK_TIMEOUT_MS: "45000",
      },
    });
    serviceSg.connections.allowFrom(tickSg, Port.tcp(8787), "scheduler tick lambda");
    new Schedule(this, "SchedulerTickSchedule", {
      scheduleName: `starfield-${cfg.stage}-scheduler-tick`,
      description: `starfield ${cfg.stage}: POST /api/internal/scheduler/tick every minute`,
      schedule: ScheduleExpression.rate(Duration.minutes(1)),
      // The flexible time window stays OFF (the L2's default): the tick is a clock, and a
      // schedule allowed to drift by minutes makes "when did this job fire" unanswerable.
      target: new LambdaInvoke(this.schedulerTick, { retryAttempts: 0 }),
    });

    this.alb = new ApplicationLoadBalancer(this, "Alb", {
      vpc,
      internetFacing: true,
      // Well above the 15 s heartbeat comment the log stream writes, so a quiet dbt step
      // never has its server-sent event connection closed mid-run. Asserted in test/synth.test.ts.
      idleTimeout: Duration.seconds(120),
      dropInvalidHeaderFields: true,
    });
    this.alb.logAccessLogs(data.accessLogs, `alb/${cfg.stage}`);

    // CloudFormation writes the ACM validation record into the Route 53 zone (no manual step).
    const host = cfg.dnsZone ? apiDomain(cfg) : undefined;
    const certificate = host
      ? new Certificate(this, "Cert", {
          domainName: host,
          validation: CertificateValidation.fromDns(props.zone),
        })
      : undefined;
    this.originHttps = Boolean(certificate);
    this.originDomain = host ?? this.alb.loadBalancerDnsName;

    const listenerPort = certificate ? 443 : 80;
    // Only CloudFront may reach the ALB. AWS publishes the edge ranges as the managed prefix list
    // `com.amazonaws.global.cloudfront.origin-facing` and keeps it current, but its id differs per
    // region and CDK has no lookup for it, so one read resolves it at deploy time. The
    // `x-origin-verify` listener condition stays: the prefix list admits every CloudFront
    // distribution in the world, the header admits only ours.
    const cloudFrontPrefixList = new AwsCustomResource(this, "CloudFrontPrefixList", {
      onUpdate: {
        service: "ec2",
        action: "describeManagedPrefixLists",
        parameters: {
          Filters: [
            {
              Name: "prefix-list-name",
              Values: ["com.amazonaws.global.cloudfront.origin-facing"],
            },
          ],
        },
        physicalResourceId: PhysicalResourceId.of(`${this.region}-cloudfront-origin-facing`),
      },
      policy: AwsCustomResourcePolicy.fromStatements([
        new PolicyStatement({ actions: ["ec2:DescribeManagedPrefixLists"], resources: ["*"] }),
      ]),
      installLatestAwsSdk: false,
    });
    this.cloudFrontPrefixListId = cloudFrontPrefixList.getResponseField(
      "PrefixLists.0.PrefixListId",
    );
    this.alb.connections.allowFrom(
      Peer.prefixList(this.cloudFrontPrefixListId),
      Port.tcp(listenerPort),
      "CloudFront origin-facing prefix list (header-verified)",
    );
    // A way in that does not depend on the edge: anything inside the VPC (a bastion, an ECS exec
    // shell, a one-off task) can still curl the listener to separate "the ALB is unhealthy" from
    // "CloudFront is unhealthy". It is not a public path — the VPC has no inbound route — and the
    // header condition still applies, so without `x-origin-verify` it answers 403.
    this.alb.connections.allowFrom(
      Peer.ipv4(VPC_CIDR),
      Port.tcp(listenerPort),
      "in-VPC debugging (header-verified)",
    );
    const listener = this.alb.addListener("Front", {
      port: listenerPort,
      // `addListener` otherwise adds its own 0.0.0.0/0 ingress rule, which would undo the two
      // rules above; the security group is managed here instead.
      open: false,
      protocol: certificate ? ApplicationProtocol.HTTPS : ApplicationProtocol.HTTP,
      certificates: certificate ? [certificate] : undefined,
      defaultAction: ListenerAction.fixedResponse(403, {
        contentType: "text/plain",
        messageBody: "Use the CloudFront URL",
      }),
    });
    listener.addTargets("Api", {
      port: 8787,
      protocol: ApplicationProtocol.HTTP,
      targets: [this.service],
      priority: 10,
      conditions: [ListenerCondition.httpHeader("x-origin-verify", [this.originVerify])],
      deregistrationDelay: Duration.seconds(15),
      healthCheck: {
        path: "/api/health",
        interval: Duration.seconds(15),
        healthyThresholdCount: 2,
      },
    });
    serviceSg.connections.allowFrom(this.alb, Port.tcp(8787));

    // Deploy alarms live here, not in the observability stack: that stack already depends on
    // this one (ALB and service metrics), and ECS must find the alarms when the service deploys.
    // Their state changes reach the alerts topic through an EventBridge rule over there.
    const period = Duration.minutes(5);
    const emf = (metricName: DeployAlarmMetric) =>
      new Metric({
        namespace: "starfield",
        metricName,
        dimensionsMap: { Stage: cfg.stage },
        statistic: Stats.SUM,
        period,
      });
    const deployAlarm: Record<DeployAlarmMetric, { metric: IMetric; threshold: number }> = {
      Target5xx: {
        metric: this.alb.metrics.httpCodeTarget(HttpCodeTarget.TARGET_5XX_COUNT, {
          period,
          statistic: Stats.SUM,
        }),
        threshold: 5,
      },
      RunnerClaimFailed: { metric: emf("RunnerClaimFailed"), threshold: 1 },
      RunCouldNotStart: { metric: emf("RunCouldNotStart"), threshold: 3 },
      RunnerAuthRejected: { metric: emf("RunnerAuthRejected"), threshold: 5 },
    };
    this.deployAlarms = deployAlarmMetrics.map(
      (m) =>
        new Alarm(this, `DeployAlarm${m}`, {
          alarmName: deployAlarmName(cfg.stage, m),
          alarmDescription: `starfield ${cfg.stage}: ${m} ≥ ${deployAlarm[m].threshold} in 5 minutes; rolls an API deployment back`,
          metric: deployAlarm[m].metric,
          threshold: deployAlarm[m].threshold,
          evaluationPeriods: 1,
          datapointsToAlarm: 1,
          comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
          treatMissingData: TreatMissingData.NOT_BREACHING,
        }),
    );
    this.service.node.addDependency(...this.deployAlarms);

    if (host && props.zone) {
      new ARecord(this, "Dns", {
        zone: props.zone,
        recordName: host,
        target: RecordTarget.fromAlias(new LoadBalancerTarget(this.alb)),
      });
    }

    new CfnOutput(this, "AlbDns", { value: this.alb.loadBalancerDnsName });
    new CfnOutput(this, "ApiOrigin", { value: this.originDomain });
    new CfnOutput(this, "InternalApiBase", { value: this.internalApiBase });
    new CfnOutput(this, "AppSecretName", { value: secrets.appSecret.secretName });
  }
}
