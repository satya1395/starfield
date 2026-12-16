import { CfnOutput, Fn, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import { HostedZone } from "aws-cdk-lib/aws-route53";
import type { Construct } from "constructs";
import { type StageConfig, zoneName } from "./config";

/**
 * Route 53 hosted zone for the stage (e.g. `dev.example.com`), delegated from the parent zone in
 * Cloudflare with a single NS record. Everything starfield needs (stage records, ACM validation) is created here by
 * CDK; the parent zone is never touched beyond that one record.
 */
export class DnsStack extends Stack {
  readonly zone: HostedZone;

  constructor(scope: Construct, id: string, cfg: StageConfig, props: StackProps) {
    super(scope, id, props);
    if (!cfg.dnsZone) throw new Error("DnsStack needs a zone (-c zone=dev.example.com)");
    this.zone = new HostedZone(this, "Zone", {
      zoneName: zoneName(cfg),
      comment: `starfield ${cfg.stage}: delegated from the parent zone in Cloudflare`,
    });
    this.zone.applyRemovalPolicy(RemovalPolicy.RETAIN);
    new CfnOutput(this, "DelegationRecord", {
      description: "Add in Cloudflare (DNS only): NS record for the subzone",
      value: `${zoneName(cfg)} NS ${Fn.join(" ", this.zone.hostedZoneNameServers ?? [])}`,
    });
  }
}
