import { App } from "aws-cdk-lib";
import { ApiStack } from "../lib/api-stack";
import { CertStack } from "../lib/cert-stack";
import { CiStack } from "../lib/ci-stack";
import { type Stage, type StageConfig, stages } from "../lib/config";
import { DataStack } from "../lib/data-stack";
import { DnsStack } from "../lib/dns-stack";
import { EcrStack, sharedEcrStackId } from "../lib/ecr-stack";
import { EdgeStack } from "../lib/edge-stack";
import { NetworkStack } from "../lib/network-stack";
import { ObservabilityStack } from "../lib/observability-stack";
import { RunnerStack } from "../lib/runner-stack";
import { SecretsStack } from "../lib/secrets-stack";
import { WebStack } from "../lib/web-stack";

/**
 * `-c stage=dev` picks the stage; `-c zone=dev.example.com` (or `dnsZone` in config) adds the
 * Route 53 zone, ACM certificates and DNS records (see docs/OPERATIONS.md). `-c githubRepo=owner/name`
 * and `-c githubOidcSubject=repo:owner@id/name@id` set who may assume the CI deploy role.
 */
export function buildApp(app: App, stage: Stage, zone?: string) {
  const base = stages[stage];
  if (!base) throw new Error(`unknown stage ${stage}`);
  const ctx = (key: string) => (app.node.tryGetContext(key) as string | undefined) || undefined;
  const cfg: StageConfig = {
    ...base,
    dnsZone: zone ?? base.dnsZone,
    githubRepo: ctx("githubRepo") ?? base.githubRepo,
    githubOidcSubject: ctx("githubOidcSubject") ?? base.githubOidcSubject,
  };
  const env = {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    // Stage config wins over the profile's default region; `-c region=` overrides for experiments.
    region: (app.node.tryGetContext("region") as string | undefined) ?? cfg.region,
  };
  const prefix = `starfield-${stage}`;

  // Shared by every stage in the account: created once per app, whatever the stage.
  const ecr =
    (app.node.tryFindChild(sharedEcrStackId) as EcrStack | undefined) ??
    new EcrStack(app, sharedEcrStackId, { env });
  const network = new NetworkStack(app, `${prefix}-network`, cfg, { env });
  const dns = cfg.dnsZone
    ? new DnsStack(app, `${prefix}-dns`, cfg, { env, crossRegionReferences: true })
    : undefined;
  const secrets = new SecretsStack(app, `${prefix}-secrets`, cfg, { env });
  const data = new DataStack(app, `${prefix}-data`, cfg, network.vpc, network.appSubnets, { env });
  const api = new ApiStack(app, `${prefix}-api`, cfg, {
    env,
    vpc: network.vpc,
    appSubnets: network.appSubnets,
    data,
    secrets,
    zone: dns?.zone,
  });
  const runner = new RunnerStack(app, `${prefix}-runner`, cfg, { env, api, secrets });
  const cert =
    cfg.dnsZone && dns
      ? new CertStack(app, `${prefix}-cert`, cfg, {
          env: { account: env.account, region: "us-east-1" },
          crossRegionReferences: true,
          zone: dns.zone,
        })
      : undefined;
  // CloudFront-scoped WAF must live in us-east-1 while web stays in the stage region; the ARN
  // crosses through `crossRegionReferences` on both stacks, so edge deploys before web.
  const edge = new EdgeStack(app, `${prefix}-edge`, cfg, {
    env: { account: env.account, region: "us-east-1" },
    crossRegionReferences: true,
  });
  const web = new WebStack(app, `${prefix}-web`, cfg, {
    env,
    crossRegionReferences: true,
    webAclArn: edge.webAclArn,
    apiOriginDomain: api.originDomain,
    apiOriginHttps: api.originHttps,
    originVerify: api.originVerify,
    certificate: cert?.certificate,
    zone: dns?.zone,
  });
  const observability = new ObservabilityStack(app, `${prefix}-observability`, cfg, api, { env });
  const ci = new CiStack(app, `${prefix}-ci`, cfg, { env });
  return { ecr, network, dns, secrets, data, api, runner, cert, edge, web, observability, ci };
}

const app = new App();
buildApp(
  app,
  (app.node.tryGetContext("stage") as Stage | undefined) ?? "dev",
  app.node.tryGetContext("zone") as string | undefined,
);
