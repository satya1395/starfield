import { resolve } from "node:path";
import { CfnOutput, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import { Platform } from "aws-cdk-lib/aws-ecr-assets";
import { Secret as EcsSecret, FargateTaskDefinition, LogDrivers } from "aws-cdk-lib/aws-ecs";
import { Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import type { Construct } from "constructs";
import type { ApiStack } from "./api-stack";
import { runnerFamily, runnerRoleNames } from "./api-stack";
import type { StageConfig } from "./config";
import { stageImage } from "./ecr-stack";
import type { SecretsStack } from "./secrets-stack";

export interface RunnerStackProps extends StackProps {
  api: ApiStack;
  secrets: SecretsStack;
}

/**
 * One-shot runner task definition: the API launches one task per queued run; the task claims a run
 * over the private Cloud Map name, executes dbt and exits. Its task role has no AWS permissions.
 */
export class RunnerStack extends Stack {
  readonly taskDefinition: FargateTaskDefinition;

  constructor(scope: Construct, id: string, cfg: StageConfig, props: RunnerStackProps) {
    super(scope, id, props);
    const prod = cfg.production;
    const logGroup = new LogGroup(this, "Logs", {
      logGroupName: `/starfield/${cfg.stage}/runner`,
      retention: prod ? RetentionDays.THREE_MONTHS : RetentionDays.ONE_MONTH,
      removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    });
    const [taskRoleName, execRoleName] = runnerRoleNames(cfg.stage);
    const taskRole = new Role(this, "TaskRole", {
      roleName: taskRoleName,
      assumedBy: new ServicePrincipal("ecs-tasks.amazonaws.com"),
      description: "starfield runner task: no AWS permissions, talks only to the API",
    });
    const executionRole = new Role(this, "ExecutionRole", {
      roleName: execRoleName,
      assumedBy: new ServicePrincipal("ecs-tasks.amazonaws.com"),
    });
    this.taskDefinition = new FargateTaskDefinition(this, "Task", {
      family: runnerFamily(cfg.stage),
      cpu: cfg.runner.cpu,
      memoryLimitMiB: cfg.runner.memory,
      ephemeralStorageGiB: 40,
      taskRole,
      executionRole,
    });
    this.taskDefinition.addContainer("runner", {
      // By digest from the shared ECR repository when `-c imageDigest.runner=` is given.
      image: stageImage(this, "runner", {
        directory: resolve(import.meta.dirname, "../../.."),
        file: "apps/runner/Dockerfile",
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
          "apps/web",
          "docs",
          ".claude",
          "secrets",
          "**/*.pem",
        ],
      }),
      logging: LogDrivers.awsLogs({ logGroup, streamPrefix: "runner" }),
      readonlyRootFilesystem: false,
      environment: {
        API_BASE: props.api.internalApiBase,
        RUNNER_WORKDIR: "/work",
        RUNNER_LOCAL_REPOS: "acme/analytics=/examples/acme-analytics-dbt",
      },
      secrets: { RUNNER_TOKEN: EcsSecret.fromSecretsManager(props.secrets.runnerToken) },
    });
    new CfnOutput(this, "TaskFamily", { value: this.taskDefinition.family });
  }
}
