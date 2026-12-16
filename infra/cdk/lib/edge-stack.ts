import { CfnOutput, Stack, type StackProps } from "aws-cdk-lib";
import { CfnWebACL } from "aws-cdk-lib/aws-wafv2";
import type { Construct } from "constructs";
import type { StageConfig } from "./config";

/** Requests per 5-minute window per source IP before the rate rule blocks that IP. */
export const RATE_LIMIT_PER_5_MIN = 2000;

/** AWS managed rule groups attached to the console distribution, in evaluation order. */
export const MANAGED_RULE_GROUPS = [
  "AWSManagedRulesCommonRuleSet",
  "AWSManagedRulesKnownBadInputsRuleSet",
] as const;

/**
 * Edge protection for the console distribution. A CloudFront-scoped WebACL can only exist in
 * us-east-1, so it gets its own stack there while `starfield-<stage>-web` stays in the stage region;
 * the ARN crosses regions through `crossRegionReferences: true` (SSM-backed), which means **this
 * stack deploys before the web stack**.
 *
 * The two managed rule groups run in **count** mode: they label and meter matches without blocking,
 * so we can read `CountedRequests` in CloudWatch and see what they would have done to real console
 * and API traffic before anything is refused. Flip a group to block by deleting its
 * `overrideAction: { count: {} }` (see docs/OPERATIONS.md "Edge protection"). The rate rule blocks
 * from the first deploy: it is per-IP and far above what a browser session produces.
 */
export class EdgeStack extends Stack {
  readonly webAcl: CfnWebACL;
  /** ARN the web stack passes to the distribution's `webAclId` (WAFv2 wants the ARN). */
  readonly webAclArn: string;

  constructor(scope: Construct, id: string, cfg: StageConfig, props?: StackProps) {
    super(scope, id, props);
    const metric = (name: string) => ({
      cloudWatchMetricsEnabled: true,
      metricName: `starfield-${cfg.stage}-${name}`,
      sampledRequestsEnabled: true,
    });

    // The managed groups are tuned for HTML form traffic; `/api/*` carries JSON bodies that
    // SizeRestrictions_BODY and the generic XSS/SQLi body rules are known to trip on. They are
    // scoped down to everything that is not the API path; the rate rule below has no scope-down
    // and therefore still covers `/api/*`.
    const notApiPath: CfnWebACL.StatementProperty = {
      notStatement: {
        statement: {
          byteMatchStatement: {
            fieldToMatch: { uriPath: {} },
            positionalConstraint: "STARTS_WITH",
            searchString: "/api/",
            textTransformations: [{ priority: 0, type: "NONE" }],
          },
        },
      },
    };

    this.webAcl = new CfnWebACL(this, "ConsoleAcl", {
      name: `starfield-${cfg.stage}-console`,
      // WAF descriptions accept a restricted character set: no parentheses.
      description: `starfield ${cfg.stage} console distribution: per-IP rate limit blocking, AWS managed rule groups counting`,
      scope: "CLOUDFRONT",
      defaultAction: { allow: {} },
      visibilityConfig: metric("console-acl"),
      rules: [
        {
          name: "RateLimitPerIp",
          priority: 0,
          action: { block: {} },
          statement: {
            rateBasedStatement: {
              limit: RATE_LIMIT_PER_5_MIN,
              aggregateKeyType: "IP",
            },
          },
          visibilityConfig: metric("rate-limit"),
        },
        ...MANAGED_RULE_GROUPS.map((name, i) => ({
          name,
          priority: i + 1,
          // Count, not block: every rule in the group is overridden to count for now.
          overrideAction: { count: {} },
          statement: {
            managedRuleGroupStatement: {
              vendorName: "AWS",
              name,
              scopeDownStatement: notApiPath,
            },
          },
          visibilityConfig: metric(name),
        })),
      ],
    });
    this.webAclArn = this.webAcl.attrArn;

    new CfnOutput(this, "WebAclArn", { value: this.webAclArn });
  }
}
