import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  Annotations,
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps,
} from "aws-cdk-lib";
import type { ICertificate } from "aws-cdk-lib/aws-certificatemanager";
import {
  AllowedMethods,
  CachePolicy,
  Function as CdnFunction,
  Distribution,
  FunctionCode,
  FunctionEventType,
  OriginProtocolPolicy,
  OriginRequestPolicy,
  SecurityPolicyProtocol,
  ViewerProtocolPolicy,
} from "aws-cdk-lib/aws-cloudfront";
import { HttpOrigin, S3BucketOrigin } from "aws-cdk-lib/aws-cloudfront-origins";
import { ARecord, type IHostedZone, RecordTarget } from "aws-cdk-lib/aws-route53";
import { CloudFrontTarget } from "aws-cdk-lib/aws-route53-targets";
import { BlockPublicAccess, Bucket, ObjectOwnership } from "aws-cdk-lib/aws-s3";
import { BucketDeployment, CacheControl, Source } from "aws-cdk-lib/aws-s3-deployment";
import type { Construct } from "constructs";
import { type StageConfig, siteDomain } from "./config";

export interface WebStackProps extends StackProps {
  /** Hostname of the API origin (custom API domain or raw ALB DNS). */
  apiOriginDomain: string;
  apiOriginHttps: boolean;
  /** Value sent as `x-origin-verify`; the ALB only forwards requests carrying it. */
  originVerify: string;
  /** us-east-1 certificate and Route 53 subzone (only when a domain is configured). */
  certificate?: ICertificate;
  zone?: IHostedZone;
  /**
   * ARN of the CloudFront-scoped WebACL in `starfield-<stage>-edge` (us-east-1). It reaches this
   * stack as a cross-region reference, so the edge stack must be deployed first.
   */
  webAclArn?: string;
}

/** Static SPA on S3 + CloudFront; `/api/*` goes to the API origin so web and API share one origin. */
/**
 * CloudFront Function (cloudfront-js-2.0) for the console's routes. Files live under `/assets/` or
 * are root files with a web file extension; every other path is an app route and gets the shell.
 */
export const SPA_REWRITE = `function handler(event) {
  var req = event.request;
  var uri = req.uri;
  var isFile =
    uri.indexOf("/assets/") === 0 ||
    /^\\/[^/]+\\.(html|js|css|map|json|txt|xml|webmanifest|ico|png|svg|jpg|jpeg|gif|webp|woff2?)$/.test(uri);
  if (!isFile) req.uri = "/index.html";
  return req;
}`;

export class WebStack extends Stack {
  readonly distribution: Distribution;
  readonly url: string;
  /** CloudFront standard access logs, prefix `cloudfront/`. */
  readonly logs: Bucket;

  constructor(scope: Construct, id: string, cfg: StageConfig, props: WebStackProps) {
    super(scope, id, props);
    const prod = cfg.production;
    const site = new Bucket(this, "Site", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !prod,
    });
    // CloudFront standard logging writes with an ACL, so this bucket must keep ACLs enabled
    // (OBJECT_WRITER); the data stack's ALB access-log bucket uses the account default, where ACLs
    // are disabled, and CloudFront cannot write to it. Same retention as that bucket.
    const logs = new Bucket(this, "Logs", {
      objectOwnership: ObjectOwnership.OBJECT_WRITER,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      lifecycleRules: [{ expiration: Duration.days(prod ? 365 : 90) }],
      removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !prod,
    });
    this.logs = logs;

    const host = cfg.dnsZone ? siteDomain(cfg) : undefined;
    // SPA routing at the edge: every app route serves index.html, and real files (the hashed
    // chunks and the few root files) are fetched as-is, so a missing chunk is a 404, never HTML
    // with a 200. A dot alone does not mark a file: app routes carry dbt names like
    // `stripe.payments`.
    const spaRewrite = new CdnFunction(this, "SpaRewrite", {
      code: FunctionCode.fromInline(SPA_REWRITE),
    });
    this.distribution = new Distribution(this, "Cdn", {
      defaultRootObject: "index.html",
      // Edge protection lives in starfield-<stage>-edge (us-east-1); see edge-stack.ts.
      webAclId: props.webAclArn,
      enableLogging: true,
      logBucket: logs,
      logFilePrefix: "cloudfront/",
      domainNames: host && props.certificate ? [host] : undefined,
      certificate: host ? props.certificate : undefined,
      minimumProtocolVersion: SecurityPolicyProtocol.TLS_V1_2_2021,
      defaultBehavior: {
        origin: S3BucketOrigin.withOriginAccessControl(site),
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        functionAssociations: [
          { function: spaRewrite, eventType: FunctionEventType.VIEWER_REQUEST },
        ],
      },
      additionalBehaviors: {
        // Run detail tails logs over server-sent events, so this behaviour carries a
        // 20-minute streaming response as well as ordinary JSON. What that needs, and what the
        // synth test asserts so none of it is lost by accident:
        //   - CACHING_DISABLED, or the edge would hold the body back waiting to store it;
        //   - ALL_VIEWER, which forwards `Accept` and `Last-Event-ID` (the resume cursor);
        //   - an origin read timeout comfortably above the stream's 15 s heartbeat comment.
        // Compression is not a risk: CloudFront only compresses its own list of content types
        // and `text/event-stream` is not on it, so JSON keeps its gzip and the stream flows.
        "/api/*": {
          origin: new HttpOrigin(props.apiOriginDomain, {
            protocolPolicy: props.apiOriginHttps
              ? OriginProtocolPolicy.HTTPS_ONLY
              : OriginProtocolPolicy.HTTP_ONLY,
            customHeaders: { "x-origin-verify": props.originVerify },
            readTimeout: Duration.seconds(60),
          }),
          allowedMethods: AllowedMethods.ALLOW_ALL,
          cachePolicy: CachePolicy.CACHING_DISABLED,
          originRequestPolicy: OriginRequestPolicy.ALL_VIEWER,
          viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
        },
      },
    });

    if (host && props.zone) {
      new ARecord(this, "Dns", {
        zone: props.zone,
        recordName: host,
        target: RecordTarget.fromAlias(new CloudFrontTarget(this.distribution)),
      });
    }
    this.url = host ? `https://${host}` : `https://${this.distribution.distributionDomainName}`;

    // `pnpm build` produces apps/web/dist; synth without it (CI lint, tests) still works.
    // `-c webDist=` points elsewhere (the synth test).
    const dist =
      (this.node.tryGetContext("webDist") as string | undefined) ??
      resolve(import.meta.dirname, "../../../apps/web/dist");
    if (existsSync(dist)) {
      // Two uploads with opposite cache rules. A hashed chunk under assets/ never changes once
      // it has its name, so browsers and the edge may keep it for a year and nothing needs
      // invalidating. The shell (index.html and the few root files) is re-checked on every load,
      // so a deploy shows up on the next navigation. Invalidating /* on every deploy would also cure stale UI,
      // but it makes every visit after every deploy cold.
      const assets = new BucketDeployment(this, "DeployAssets", {
        sources: [Source.asset(dist)],
        destinationBucket: site,
        exclude: ["*"],
        include: ["assets/*"],
        cacheControl: [CacheControl.fromString("public, max-age=31536000, immutable")],
        // Keep previous builds' hashed chunks: a tab opened before a deploy still lazy-loads
        // its own chunks instead of breaking. Assets are ~1 MB per build; no cleanup needed yet.
        prune: false,
      });
      const shell = new BucketDeployment(this, "DeployShell", {
        sources: [Source.asset(dist)],
        destinationBucket: site,
        exclude: ["assets/*"],
        cacheControl: [CacheControl.fromString("no-cache")],
        distribution: this.distribution,
        // The SPA rewrite maps every route to /index.html before the cache lookup, so these are
        // the only keys that can go stale.
        distributionPaths: ["/index.html", "/"],
        prune: false,
      });
      // The new shell names the new chunks, so it may only go live once they are uploaded.
      shell.node.addDependency(assets);
    } else {
      Annotations.of(this).addWarning("apps/web/dist not found; run pnpm build before deploying");
    }

    new CfnOutput(this, "Url", { value: this.url });
  }
}
