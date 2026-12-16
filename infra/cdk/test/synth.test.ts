import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { App, type Stack } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { AssetManifestArtifact } from "aws-cdk-lib/cx-api";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../bin/starfield";
import { deployAlarmMetrics } from "../lib/api-stack";
import { MANAGED_RULE_GROUPS, RATE_LIMIT_PER_5_MIN } from "../lib/edge-stack";

// Synthesize into scratch dirs removed after each test (a bare `new App()` leaks a temp dir per run).
const outdirs: string[] = [];
const app = (context?: Record<string, string>) => {
  const outdir = mkdtempSync(join(tmpdir(), "starfield-cdk-test-"));
  outdirs.push(outdir);
  return new App({ outdir, context });
};

const API_DIGEST = `sha256:${"a".repeat(64)}`;
const RUNNER_DIGEST = `sha256:${"b".repeat(64)}`;
const digests = { "imageDigest.api": API_DIGEST, "imageDigest.runner": RUNNER_DIGEST };

/** The (single) container image of a stack's (single) task definition, as a JSON string. */
const imageOf = (stack: Stack) => {
  const defs = Object.values(Template.fromStack(stack).findResources("AWS::ECS::TaskDefinition"));
  expect(defs).toHaveLength(1);
  return JSON.stringify(defs[0]?.Properties.ContainerDefinitions[0].Image);
};

/** Docker images CDK would build and publish for a stack at deploy time. */
const dockerAssetsOf = (root: App, stack: Stack) => {
  const manifest = root.synth().artifacts.find((a) => a.id === `${stack.artifactId}.assets`);
  if (!(manifest instanceof AssetManifestArtifact)) throw new Error("asset manifest expected");
  return Object.keys(manifest.contents.dockerImages ?? {});
};
afterEach(() => {
  for (const d of outdirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

process.env.CDK_DEFAULT_ACCOUNT ??= "123456789012";
process.env.CDK_DEFAULT_REGION ??= "us-east-1";

describe("cdk app", () => {
  it("dev: Neon (no RDS), header-verified ALB, private buckets", () => {
    const { data, secrets, api, web } = buildApp(app(), "dev");
    const dataT = Template.fromStack(data);
    dataT.resourceCountIs("AWS::RDS::DBInstance", 0);
    dataT.hasResourceProperties("AWS::S3::Bucket", {
      PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicAcls: true }),
    });
    Template.fromStack(secrets).hasResourceProperties("AWS::SecretsManager::Secret", {
      Name: "starfield/dev/app",
    });

    const apiT = Template.fromStack(api);
    apiT.hasResourceProperties("AWS::ElasticLoadBalancingV2::ListenerRule", {
      Conditions: Match.arrayWith([
        Match.objectLike({
          Field: "http-header",
          HttpHeaderConfig: { HttpHeaderName: "x-origin-verify", Values: Match.anyValue() },
        }),
      ]),
    });
    apiT.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
      DefaultActions: [Match.objectLike({ Type: "fixed-response" })],
    });
    apiT.hasResourceProperties("AWS::ECS::TaskDefinition", {
      ContainerDefinitions: [
        Match.objectLike({
          Environment: Match.arrayWith([
            { Name: "AUTH_DEV_LOGIN", Value: "false" },
            { Name: "RUNNER_LAUNCH", Value: "ecs" },
          ]),
        }),
      ],
    });
    // Runner tasks reach the API privately; the ALB has a single header-guarded rule.
    apiT.resourceCountIs("AWS::ElasticLoadBalancingV2::ListenerRule", 1);
    apiT.hasResourceProperties("AWS::ServiceDiscovery::Service", { Name: "api" });
    apiT.hasResourceProperties("AWS::EC2::SecurityGroupIngress", {
      FromPort: 8787,
      SourceSecurityGroupId: Match.anyValue(),
    });

    Template.fromStack(web).hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        CacheBehaviors: [Match.objectLike({ PathPattern: "/api/*" })],
      }),
    });
  });

  // Run detail tails logs over server-sent events through the same `/api/*` path, so a
  // response can now stay open for twenty minutes. Three settings keep that working, and none of
  // them is obviously about streaming when read on its own — hence this test.
  it("the /api/* path can carry a long server-sent event stream", () => {
    const { api, web } = buildApp(app(), "dev");

    Template.fromStack(web).hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        CacheBehaviors: [
          Match.objectLike({
            PathPattern: "/api/*",
            // Nothing is stored, so nothing is buffered waiting to be stored.
            CachePolicyId: "4135ea2d-6df8-44a3-9df3-4b5a84be39ad", // Managed-CachingDisabled
            // AllViewer forwards every header, which is how `Accept: text/event-stream` and the
            // `Last-Event-ID` resume cursor reach the API at all.
            OriginRequestPolicyId: "216adef6-5c7f-47e4-b989-5492eafa07d3", // Managed-AllViewer
          }),
        ],
        Origins: Match.arrayWith([
          Match.objectLike({
            // The gap CloudFront tolerates between packets from the origin: four heartbeats.
            CustomOriginConfig: Match.objectLike({ OriginReadTimeout: 60 }),
          }),
        ]),
      }),
    });

    // The ALB closes an idle connection after this; the stream's heartbeat is every 15 s.
    Template.fromStack(api).hasResourceProperties("AWS::ElasticLoadBalancingV2::LoadBalancer", {
      LoadBalancerAttributes: Match.arrayWith([
        { Key: "idle_timeout.timeout_seconds", Value: "120" },
      ]),
    });
  });

  it("edge: us-east-1 WebACL with a blocking per-IP rate rule and two counting managed groups", () => {
    const { edge } = buildApp(app(), "dev");
    expect(edge.stackName).toBe("starfield-dev-edge");
    expect(edge.region).toBe("us-east-1");
    const t = Template.fromStack(edge);
    t.resourceCountIs("AWS::WAFv2::WebACL", 1);
    t.hasResourceProperties("AWS::WAFv2::WebACL", {
      Name: "starfield-dev-console",
      Scope: "CLOUDFRONT",
      DefaultAction: { Allow: {} },
      VisibilityConfig: Match.objectLike({ CloudWatchMetricsEnabled: true }),
      Rules: Match.arrayWith([
        {
          Name: "RateLimitPerIp",
          Priority: 0,
          Action: { Block: {} },
          Statement: {
            RateBasedStatement: { Limit: RATE_LIMIT_PER_5_MIN, AggregateKeyType: "IP" },
          },
          VisibilityConfig: Match.objectLike({
            CloudWatchMetricsEnabled: true,
            MetricName: "starfield-dev-rate-limit",
          }),
        },
      ]),
    });
    // Both managed groups run in count mode, scoped down to everything that is not /api/*.
    for (const name of MANAGED_RULE_GROUPS) {
      t.hasResourceProperties("AWS::WAFv2::WebACL", {
        Rules: Match.arrayWith([
          Match.objectLike({
            Name: name,
            OverrideAction: { Count: {} },
            Statement: {
              ManagedRuleGroupStatement: Match.objectLike({
                VendorName: "AWS",
                Name: name,
                ScopeDownStatement: {
                  NotStatement: {
                    Statement: {
                      ByteMatchStatement: Match.objectLike({
                        FieldToMatch: { UriPath: {} },
                        PositionalConstraint: "STARTS_WITH",
                        SearchString: "/api/",
                      }),
                    },
                  },
                },
              }),
            },
            VisibilityConfig: Match.objectLike({ CloudWatchMetricsEnabled: true }),
          }),
        ]),
      });
    }
    // The rate rule applies to every path, `/api/*` included: it carries no scope-down.
    const acl = Object.values(t.findResources("AWS::WAFv2::WebACL"))[0];
    const rate = acl?.Properties.Rules.find((r: { Name: string }) => r.Name === "RateLimitPerIp");
    expect(rate.Statement.RateBasedStatement.ScopeDownStatement).toBeUndefined();
  });

  it("web: the distribution carries the edge WebACL and logs to its own bucket", () => {
    const { web } = buildApp(app(), "dev");
    const t = Template.fromStack(web);
    t.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        // Cross-region reference to starfield-dev-edge, so the ARN is a token, not a literal.
        WebACLId: Match.anyValue(),
        Logging: Match.objectLike({ Prefix: "cloudfront/", Bucket: Match.anyValue() }),
      }),
    });
    // CloudFront standard logging needs ACLs on the bucket (OBJECT_WRITER), and the same
    // retention as the ALB access-log bucket: 90 days off production.
    t.hasResourceProperties("AWS::S3::Bucket", {
      OwnershipControls: { Rules: [{ ObjectOwnership: "ObjectWriter" }] },
      LifecycleConfiguration: {
        Rules: Match.arrayWith([Match.objectLike({ ExpirationInDays: 90, Status: "Enabled" })]),
      },
    });
  });

  it("prod: CloudFront logs are kept a year and the bucket is retained", () => {
    const t = Template.fromStack(buildApp(app(), "prod").web);
    t.hasResourceProperties("AWS::S3::Bucket", {
      OwnershipControls: { Rules: [{ ObjectOwnership: "ObjectWriter" }] },
      LifecycleConfiguration: {
        Rules: Match.arrayWith([Match.objectLike({ ExpirationInDays: 365 })]),
      },
    });
  });

  it("api: the ALB admits the CloudFront prefix list and the VPC, never 0.0.0.0/0", () => {
    const { api } = buildApp(app(), "dev", "dev.example.com");
    const t = Template.fromStack(api);
    // No ingress rule anywhere in the stack opens a port to the whole internet — neither inline
    // on a security group nor as a standalone AWS::EC2::SecurityGroupIngress.
    const ingress = [
      ...Object.values(t.findResources("AWS::EC2::SecurityGroup")).flatMap(
        (r) => r.Properties?.SecurityGroupIngress ?? [],
      ),
      ...Object.values(t.findResources("AWS::EC2::SecurityGroupIngress")).map((r) => r.Properties),
    ];
    expect(ingress.length).toBeGreaterThan(0);
    expect(ingress.filter((r) => r?.CidrIp === "0.0.0.0/0")).toEqual([]);
    expect(ingress.filter((r) => r?.CidrIpv6 === "::/0")).toEqual([]);
    // 443 comes in from the managed prefix list, whose id one read resolves at deploy time. The
    // id is a token, so CDK renders this rule as its own resource rather than inline.
    t.hasResourceProperties("AWS::EC2::SecurityGroupIngress", {
      FromPort: 443,
      ToPort: 443,
      SourcePrefixListId: Match.anyValue(),
    });
    t.hasResourceProperties("Custom::AWS", {
      Update: Match.serializedJson(
        Match.objectLike({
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
        }),
      ),
    });
    // ...and from inside the VPC (the network stack exports the CIDR), the way left open for
    // reaching the ALB without going through the edge.
    t.hasResourceProperties("AWS::EC2::SecurityGroup", {
      SecurityGroupIngress: [
        {
          CidrIp: "10.40.0.0/16",
          Description: "in-VPC debugging (header-verified)",
          FromPort: 443,
          IpProtocol: "tcp",
          ToPort: 443,
        },
      ],
    });
    // The header condition is still the second gate.
    t.hasResourceProperties("AWS::ElasticLoadBalancingV2::ListenerRule", {
      Conditions: Match.arrayWith([
        Match.objectLike({ Field: "http-header", HttpHeaderConfig: Match.anyValue() }),
      ]),
    });
  });

  it("dedicated: RDS Multi-AZ with retained storage (Marketplace tier keeps the rds path alive)", () => {
    const { data } = buildApp(app(), "dedicated");
    const t = Template.fromStack(data);
    t.hasResourceProperties("AWS::RDS::DBInstance", { MultiAZ: true, DeletionProtection: true });
    t.hasResource("AWS::RDS::DBInstance", { DeletionPolicy: "Retain" });
    t.hasResourceProperties("AWS::EC2::SecurityGroup", {
      SecurityGroupIngress: Match.arrayWith([Match.objectLike({ FromPort: 5432 })]),
    });
  });

  it("dev: no NAT gateway, tasks get public IPs", () => {
    const { network, api } = buildApp(app(), "dev");
    Template.fromStack(network).resourceCountIs("AWS::EC2::NatGateway", 0);
    Template.fromStack(network).resourceCountIs("AWS::EC2::VPCEndpoint", 1);
    Template.fromStack(api).hasResourceProperties("AWS::ECS::Service", {
      NetworkConfiguration: {
        AwsvpcConfiguration: Match.objectLike({ AssignPublicIp: "ENABLED" }),
      },
    });
  });

  it("prod: NAT gateways and interface endpoints", () => {
    const { network } = buildApp(app(), "prod");
    Template.fromStack(network).resourceCountIs("AWS::EC2::NatGateway", 2);
    Template.fromStack(network).resourceCountIs("AWS::EC2::VPCEndpoint", 5);
  });

  it("domain: Route 53 subzone, certificates validated in it, alias records", () => {
    const { api, web, cert, dns } = buildApp(app(), "dev", "dev.example.com");
    if (!dns) throw new Error("dns stack expected");
    Template.fromStack(dns).hasResourceProperties("AWS::Route53::HostedZone", {
      Name: "dev.example.com.",
    });
    Template.fromStack(api).hasResourceProperties("AWS::Route53::RecordSet", {
      Name: "api.dev.example.com.",
      Type: "A",
    });
    Template.fromStack(web).hasResourceProperties("AWS::Route53::RecordSet", {
      Name: "dev.example.com.",
      Type: "A",
    });
    Template.fromStack(api).hasResourceProperties("AWS::CertificateManager::Certificate", {
      DomainName: "api.dev.example.com",
      ValidationMethod: "DNS",
    });
    Template.fromStack(api).hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
      Port: 443,
      Protocol: "HTTPS",
    });
    if (!cert) throw new Error("cert stack expected");
    Template.fromStack(cert).hasResourceProperties("AWS::CertificateManager::Certificate", {
      DomainName: "dev.example.com",
    });
    Template.fromStack(web).hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({ Aliases: ["dev.example.com"] }),
    });
  });

  it("shared ECR: immutable, scanned, last 50 images, retained; CI may push", () => {
    const { ecr, ci } = buildApp(app(), "dev");
    expect(ecr.stackName).toBe("starfield-shared-ecr");
    const t = Template.fromStack(ecr);
    t.resourceCountIs("AWS::ECR::Repository", 2);
    for (const name of ["starfield/api", "starfield/runner"]) {
      t.hasResource("AWS::ECR::Repository", {
        DeletionPolicy: "Retain",
        Properties: Match.objectLike({
          RepositoryName: name,
          ImageTagMutability: "IMMUTABLE",
          ImageScanningConfiguration: { ScanOnPush: true },
          LifecyclePolicy: {
            LifecyclePolicyText: Match.stringLikeRegexp('"countNumber":50'),
          },
        }),
      });
    }
    const ciPolicies = JSON.stringify(Template.fromStack(ci).findResources("AWS::IAM::Policy"));
    for (const action of ["ecr:PutImage", "ecr:GetAuthorizationToken", "ecr:DescribeImages"])
      expect(ciPolicies).toContain(action);
    expect(ciPolicies).toContain("repository/starfield/api");
    expect(ciPolicies).toContain("repository/starfield/runner");
    // By default the role trusts the name-based subject only.
    const trust = JSON.stringify(Template.fromStack(ci).findResources("AWS::IAM::Role"));
    expect(trust).toContain("repo:satya1395/starfield:environment:*");
    expect(trust).toContain("repo:satya1395/starfield:ref:refs/heads/main");
    expect(trust).not.toContain("@");
  });

  it("githubRepo and githubOidcSubject context: the deploy role trusts that repository", () => {
    const { ci } = buildApp(
      app({ githubRepo: "acme/starfield", githubOidcSubject: "repo:acme@1/starfield@2" }),
      "dev",
    );
    const trust = JSON.stringify(Template.fromStack(ci).findResources("AWS::IAM::Role"));
    // An immutable-subject repository's tokens carry only that form, or every CI job is refused
    // with "Not authorized to perform AssumeRoleWithWebIdentity".
    expect(trust).toContain("repo:acme@1/starfield@2:environment:*");
    expect(trust).toContain("repo:acme@1/starfield@2:ref:refs/heads/main");
    expect(trust).toContain("repo:acme/starfield:ref:refs/heads/main");
    expect(trust).not.toContain("satya1395");
  });

  it("without imageDigest context: API and runner images are built from local assets", () => {
    const root = app();
    const { api, runner } = buildApp(root, "dev");
    for (const stack of [api, runner]) {
      expect(imageOf(stack)).toContain("container-assets");
      expect(dockerAssetsOf(root, stack)).toHaveLength(1);
    }
  });

  it("with imageDigest context: task definitions pull the shared repositories by digest", () => {
    const root = app(digests);
    const { api, runner } = buildApp(root, "staging");
    const cases = [
      { stack: api, repo: "starfield/api", digest: API_DIGEST },
      { stack: runner, repo: "starfield/runner", digest: RUNNER_DIGEST },
    ];
    for (const { stack, repo, digest } of cases) {
      const image = imageOf(stack);
      // `<account>.dkr.ecr.<region>.<suffix>/starfield/api@sha256:…`, never `:sha256:…`.
      expect(image).toContain(`/${repo}@${digest}"`);
      expect(image).not.toContain(`:${digest}`);
      expect(image).not.toContain("container-assets");
      expect(dockerAssetsOf(root, stack)).toHaveLength(0);
      // The execution role may pull from that repository.
      const policies = JSON.stringify(Template.fromStack(stack).findResources("AWS::IAM::Policy"));
      expect(policies).toContain("ecr:BatchGetImage");
      expect(policies).toContain(`repository/${repo}`);
      expect(policies).toContain("ecr:GetAuthorizationToken");
    }
  });

  it("rejects an image tag where a digest is expected", () => {
    expect(() => buildApp(app({ "imageDigest.runner": "latest" }), "dev")).toThrow(
      /imageDigest\.runner must be an image digest/,
    );
  });

  for (const stage of ["dev", "prod"] as const) {
    it(`${stage}: four deploy alarms roll the API service back`, () => {
      const { api, observability } = buildApp(app(), stage);
      const t = Template.fromStack(api);
      t.resourceCountIs("AWS::CloudWatch::Alarm", 4);
      const common = {
        EvaluationPeriods: 1,
        DatapointsToAlarm: 1,
        Period: 300,
        Statistic: "Sum",
        ComparisonOperator: "GreaterThanOrEqualToThreshold",
        TreatMissingData: "notBreaching",
      };
      t.hasResourceProperties("AWS::CloudWatch::Alarm", {
        ...common,
        AlarmName: `starfield-${stage}-Target5xx`,
        Namespace: "AWS/ApplicationELB",
        MetricName: "HTTPCode_Target_5XX_Count",
        Threshold: 5,
      });
      const emf = { RunnerClaimFailed: 1, RunCouldNotStart: 3, RunnerAuthRejected: 5 };
      for (const [metric, threshold] of Object.entries(emf))
        t.hasResourceProperties("AWS::CloudWatch::Alarm", {
          ...common,
          AlarmName: `starfield-${stage}-${metric}`,
          Namespace: "starfield",
          MetricName: metric,
          Dimensions: [{ Name: "Stage", Value: stage }],
          Threshold: threshold,
        });

      const names = deployAlarmMetrics.map((m) => `starfield-${stage}-${m}`);
      t.hasResourceProperties("AWS::ECS::Service", {
        DeploymentConfiguration: Match.objectLike({
          Alarms: { AlarmNames: names, Enable: true, Rollback: true },
          DeploymentCircuitBreaker: { Enable: true, Rollback: true },
        }),
      });
      // The alarms exist before the service that names them.
      const [service] = Object.values(t.findResources("AWS::ECS::Service"));
      expect(service?.DependsOn).toEqual(
        expect.arrayContaining(Object.keys(t.findResources("AWS::CloudWatch::Alarm"))),
      );
      // The API tells its metrics which stage they belong to.
      t.hasResourceProperties("AWS::ECS::TaskDefinition", {
        ContainerDefinitions: [
          Match.objectLike({ Environment: Match.arrayWith([{ Name: "STAGE", Value: stage }]) }),
        ],
      });
      // Their state changes reach the existing alerts topic.
      Template.fromStack(observability).hasResourceProperties("AWS::Events::Rule", {
        EventPattern: {
          source: ["aws.cloudwatch"],
          "detail-type": ["CloudWatch Alarm State Change"],
          detail: { alarmName: names },
        },
        Targets: [Match.objectLike({ Arn: { Ref: Match.stringLikeRegexp("^StageAlarmsAlerts") } })],
      });
    });
  }

  it("dev: Container Insights is on for the cluster both services share", () => {
    const { api } = buildApp(app(), "dev");
    Template.fromStack(api).hasResourceProperties("AWS::ECS::Cluster", {
      ClusterSettings: [{ Name: "containerInsights", Value: "enabled" }],
    });
  });

  it("dev: EventBridge Scheduler ticks the API through a VPC Lambda", () => {
    const { api } = buildApp(app(), "dev");
    const t = Template.fromStack(api);

    // One schedule, once a minute, no flexible time window (30 s is not offered by the service).
    t.resourceCountIs("AWS::Scheduler::Schedule", 1);
    t.hasResourceProperties("AWS::Scheduler::Schedule", {
      Name: "starfield-dev-scheduler-tick",
      ScheduleExpression: "rate(1 minute)",
      FlexibleTimeWindow: { Mode: "OFF" },
      State: "ENABLED",
      Target: Match.objectLike({
        Arn: { "Fn::GetAtt": [Match.stringLikeRegexp("^SchedulerTick"), "Arn"] },
        RetryPolicy: Match.objectLike({ MaximumRetryAttempts: 0 }),
      }),
    });

    // The Lambda is in the VPC (that is the only way to the private Cloud Map name) and calls
    // the internal base the runner uses, not the ALB.
    t.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: "starfield-dev-scheduler-tick",
      Runtime: "nodejs22.x",
      Timeout: 50,
      VpcConfig: Match.objectLike({ SubnetIds: Match.anyValue() }),
      Environment: {
        Variables: Match.objectLike({ API_BASE: "http://api.starfield-dev.local:8787" }),
      },
    });

    // …and the API service admits it on 8787, the way it admits runner tasks.
    const lambdaSg = Object.entries(t.findResources("AWS::EC2::SecurityGroup")).find(
      ([, r]) => r.Properties?.GroupDescription === "starfield scheduler tick lambda",
    );
    expect(lambdaSg).toBeDefined();
    t.hasResourceProperties("AWS::EC2::SecurityGroupIngress", {
      FromPort: 8787,
      ToPort: 8787,
      Description: "scheduler tick lambda",
      SourceSecurityGroupId: { "Fn::GetAtt": [lambdaSg?.[0], "GroupId"] },
    });

    // The API task stops ticking on its own timer, and holds the same shared secret.
    t.hasResourceProperties("AWS::ECS::TaskDefinition", {
      ContainerDefinitions: [
        Match.objectLike({
          Environment: Match.arrayWith([{ Name: "SCHEDULER_IN_PROCESS", Value: "false" }]),
          Secrets: Match.arrayWith([Match.objectLike({ Name: "SCHEDULER_TOKEN" })]),
        }),
      ],
    });
  });

  it("dev: the tick secret is generated, not an app-secret key an operator must sync", () => {
    const { secrets } = buildApp(app(), "dev");
    Template.fromStack(secrets).hasResourceProperties("AWS::SecretsManager::Secret", {
      Name: "starfield/dev/scheduler-token",
      GenerateSecretString: Match.objectLike({ PasswordLength: 48 }),
    });
  });

  it("dev: the alerts topic, eight alarms and the request-log metric filters", () => {
    const { api, observability } = buildApp(app(), "dev");
    const t = Template.fromStack(observability);
    t.hasResourceProperties("AWS::SNS::Topic", { TopicName: "starfield-dev-alerts" });
    // No `-c alertEmail`: the topic is created, nothing is subscribed.
    t.resourceCountIs("AWS::SNS::Subscription", 0);

    t.resourceCountIs("AWS::CloudWatch::Alarm", 8);
    const expected: Record<string, Record<string, unknown>> = {
      // 5xx as a share of requests, so a quiet stage is not alarmed by one error.
      Api5xxRate: { Threshold: 2, ComparisonOperator: "GreaterThanThreshold" },
      ApiLatencyP99: { Threshold: 3, ExtendedStatistic: "p99", Period: 300 },
      ApiCpuHigh: { Threshold: 85 },
      OldestQueuedRun: { Threshold: 300, MetricName: "OldestQueuedRunAgeSeconds" },
      NoScheduledRunSuccess: {
        Threshold: 1,
        ComparisonOperator: "LessThanThreshold",
        // No data is the failure: a scheduler that stopped ticking emits nothing at all.
        TreatMissingData: "breaching",
        Period: 43200,
        MetricName: "ScheduledRunSucceeded",
      },
      WebhookFailures: { Threshold: 0, Period: 900, MetricName: "WebhookDelivery" },
      NeonConnectionErrors: { Threshold: 0, MetricName: "NeonConnectionErrors" },
      // The scheduler's clock is a Lambda, so its errors are the scheduler stopping.
      SchedulerTickErrors: { Threshold: 2, MetricName: "Errors", Namespace: "AWS/Lambda" },
    };
    for (const [name, props] of Object.entries(expected))
      t.hasResourceProperties("AWS::CloudWatch::Alarm", {
        AlarmName: `starfield-dev-${name}`,
        // Every alarm says what to look at first and links the runbook.
        AlarmDescription: Match.stringLikeRegexp("docs/OPERATIONS\\.md#observability"),
        ...props,
      });

    // Four request-log filters plus the Neon one, all dimensioned by the line's own `stage` field.
    const filters = t.findResources("AWS::Logs::MetricFilter");
    expect(Object.keys(filters)).toHaveLength(5);
    for (const name of ["Log5xx", "LogSlowRequests", "Log402", "Log401", "NeonConnectionErrors"])
      t.hasResourceProperties("AWS::Logs::MetricFilter", {
        LogGroupName: { "Fn::ImportValue": Match.anyValue() },
        MetricTransformations: [
          Match.objectLike({
            MetricName: name,
            MetricNamespace: "starfield",
            Dimensions: [{ Key: "Stage", Value: "$.stage" }],
          }),
        ],
      });
    // The filters sit on the API's own request-log group, not a new one.
    Template.fromStack(api).hasResourceProperties("AWS::Logs::LogGroup", {
      LogGroupName: "/starfield/dev/api",
    });

    // Runner task failures are an event, not an alarm: ECS has no per-task exit-code metric.
    t.hasResourceProperties("AWS::Events::Rule", {
      EventPattern: Match.objectLike({
        source: ["aws.ecs"],
        "detail-type": ["ECS Task State Change"],
        detail: Match.objectLike({
          lastStatus: ["STOPPED"],
          group: ["family:starfield-dev-runner"],
          containers: { exitCode: [{ "anything-but": [0] }] },
        }),
      }),
    });
  });

  it("subscribes an address given with -c alertEmail", () => {
    const { observability } = buildApp(app({ alertEmail: "ops@example.com" }), "dev");
    Template.fromStack(observability).hasResourceProperties("AWS::SNS::Subscription", {
      Protocol: "email",
      Endpoint: "ops@example.com",
    });
  });

  it("prod: the same alarms and topic exist", () => {
    const { observability } = buildApp(app(), "prod");
    const t = Template.fromStack(observability);
    t.hasResourceProperties("AWS::SNS::Topic", { TopicName: "starfield-prod-alerts" });
    t.resourceCountIs("AWS::CloudWatch::Alarm", 8);
    t.resourceCountIs("AWS::Logs::MetricFilter", 5);
  });
});

describe("web stack details", () => {
  it("the edge sends app routes to the shell, dotted dbt names included, and files as they are", async () => {
    const { SPA_REWRITE } = await import("../lib/web-stack");
    const handler = new Function(`${SPA_REWRITE}; return handler;`)() as (e: {
      request: { uri: string };
    }) => { uri: string };
    const served = (uri: string) => handler({ request: { uri } }).uri;
    expect(served("/w/acme/p/analytics/models/stripe.payments")).toBe("/index.html");
    expect(served("/w/acme/p/analytics/runs")).toBe("/index.html");
    expect(served("/assets/index-3f9a.js")).toBe("/assets/index-3f9a.js");
    expect(served("/favicon.svg")).toBe("/favicon.svg");
    expect(served("/index.html")).toBe("/index.html");
  });

  it("the shell is uploaded only after the chunks it names", () => {
    const dist = mkdtempSync(join(tmpdir(), "starfield-web-dist-"));
    outdirs.push(dist);
    mkdirSync(join(dist, "assets"));
    writeFileSync(join(dist, "index.html"), "<script src=/assets/a.js></script>");
    writeFileSync(join(dist, "assets/a.js"), "");
    const { web } = buildApp(app({ webDist: dist }), "dev");
    const deployments = Template.fromStack(web).findResources("Custom::CDKBucketDeployment");
    const shell = Object.entries(deployments).find(([id]) => id.startsWith("DeployShell"));
    const assets = Object.keys(deployments).find((id) => id.startsWith("DeployAssets"));
    expect(assets).toBeDefined();
    expect(shell?.[1].DependsOn).toEqual(
      expect.arrayContaining([expect.stringMatching(/^DeployAssets/)]),
    );
  });

  it("released images are kept apart from the rolling limit of 50 builds", () => {
    const { ecr } = buildApp(app(), "dev");
    const repos = Template.fromStack(ecr).findResources("AWS::ECR::Repository");
    for (const repo of Object.values(repos)) {
      const rules = JSON.parse(repo.Properties.LifecyclePolicy.LifecyclePolicyText).rules;
      expect(rules[0]).toMatchObject({
        rulePriority: 1,
        selection: { tagStatus: "tagged", tagPrefixList: ["release-"], countNumber: 100 },
      });
      expect(rules[1]).toMatchObject({
        rulePriority: 2,
        selection: { tagStatus: "any", countNumber: 50 },
      });
    }
  });
});
