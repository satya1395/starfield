import { CfnOutput, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import { type CfnSecret, Secret } from "aws-cdk-lib/aws-secretsmanager";
import type { Construct } from "constructs";
import type { StageConfig } from "./config";

/** Keys of `starfield/<stage>/app`, synced by `pnpm secrets:sync` from environment variables. */
export const APP_SECRET_KEYS = [
  "DATABASE_URL",
  "DB_APP_URL",
  "WORKOS_CLIENT_ID",
  "WORKOS_API_KEY",
  "WORKOS_REDIRECT_URI",
  "GITHUB_WEBHOOK_SECRET",
  // GitHub App per stage: the slug the install button links to, and the credentials the API
  // signs installation-token requests with. The private key travels base64-encoded so it
  // survives a JSON secret and an ECS environment variable as one line.
  "GITHUB_APP_SLUG",
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY_B64",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "PUBLIC_ORIGIN",
  "WEB_ORIGIN",
  "EMAIL_FROM",
  // Support console: the bearer token /api/staff/* accepts. Empty closes that
  // surface (every staff route 404s), so a stage may ship without it and add it later.
  "STAFF_API_TOKEN",
] as const;

/**
 * Secrets the API boots from. Deployed first and retained; values are pushed with
 * `pnpm secrets:sync` (laptop: from .env; CI: from GitHub environment secrets) before the API
 * stack exists, so no deploy ever waits on a hand-edited secret.
 */
export class SecretsStack extends Stack {
  readonly appSecret: Secret;
  readonly sessionSecret: Secret;
  readonly runnerToken: Secret;
  readonly schedulerToken: Secret;

  constructor(scope: Construct, id: string, cfg: StageConfig, props?: StackProps) {
    super(scope, id, props);
    const template: Record<string, string> = {};
    for (const k of APP_SECRET_KEYS) template[k] = "";
    this.appSecret = new Secret(this, "AppSecret", {
      secretName: `starfield/${cfg.stage}/app`,
      description: "API settings synced by pnpm secrets:sync (DATABASE_URL, WorkOS, origins)",
      generateSecretString: {
        secretStringTemplate: JSON.stringify(template),
        generateStringKey: "SEED",
        excludePunctuation: true,
      },
      removalPolicy: RemovalPolicy.RETAIN,
    });
    /**
     * The template above must only ever create this secret, never update it. If a
     * `cdk deploy --all` re-applied it after the key list changed, it would empty DATABASE_URL
     * and DB_APP_URL, and every new API task would crash at boot until `pnpm secrets:sync`
     * put the values back. Dropping the property from
     * the synthesized template leaves CloudFormation nothing to write: it is only read at
     * creation, so a fresh stage still gets the empty shape.
     */
    (this.appSecret.node.defaultChild as CfnSecret).addDeletionOverride(
      "Properties.GenerateSecretString",
    );
    this.sessionSecret = new Secret(this, "SessionSecret", {
      secretName: `starfield/${cfg.stage}/session`,
      generateSecretString: { passwordLength: 64, excludePunctuation: true },
      removalPolicy: RemovalPolicy.RETAIN,
    });
    this.runnerToken = new Secret(this, "RunnerToken", {
      secretName: `starfield/${cfg.stage}/runner-token`,
      generateSecretString: { passwordLength: 48, excludePunctuation: true },
      removalPolicy: RemovalPolicy.RETAIN,
    });
    /**
     * Shared secret between the EventBridge tick Lambda and the API's
     * `/api/internal/scheduler/tick` route. Generated here like the runner token rather
     * than added to APP_SECRET_KEYS: nobody has to hold or sync a value, and `pnpm secrets:sync`
     * stays a list of settings an operator actually chooses.
     */
    this.schedulerToken = new Secret(this, "SchedulerToken", {
      secretName: `starfield/${cfg.stage}/scheduler-token`,
      generateSecretString: { passwordLength: 48, excludePunctuation: true },
      removalPolicy: RemovalPolicy.RETAIN,
    });
    new CfnOutput(this, "AppSecretName", { value: this.appSecret.secretName });
  }
}
