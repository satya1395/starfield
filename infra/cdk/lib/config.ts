/**
 * `dev`/`staging`/`prod` are the shared platform (Neon end to end, STACK.md §9). `dedicated` is
 * the shape of a single-tenant deployment with its own RDS; synth-tested, not deployed.
 */
export type Stage = "dev" | "staging" | "prod" | "dedicated";

export interface StageConfig {
  stage: Stage;
  /** Production posture: retained data, Multi-AZ, deletion protection, two NAT gateways. */
  production: boolean;
  /**
   * DNS zone delegated to Route 53 for this stage, e.g. `dev.example.com` (parent zone stays in
   * Cloudflare with one NS record). The site lives at the zone apex and the ALB at `api.<zone>`.
   * Renaming the brand later means a new zone name and a redeploy of the dns/cert/api/web stacks.
   * When unset the CloudFront default URL and a plain-HTTP ALB origin are used.
   */
  dnsZone?: string;
  /**
   * `true`: tasks run in private subnets behind NAT gateways with VPC interface endpoints.
   * `false` (dev): tasks run in public subnets with public IPs; no NAT or interface endpoints
   * (~$60/month less). Security groups still admit only the ALB and runner traffic.
   */
  natGateway: boolean;
  /** Password-less seeded login. Never on a public URL; WorkOS is the login for AWS stages. */
  devLogin: boolean;
  /**
   * `neon`: DATABASE_URL comes from the operator-filled app secret (no database in AWS).
   * `rds`: an RDS Postgres instance is created and its credentials are injected as DB_*.
   */
  database: "neon" | "rds";
  /** RDS instance class (`t4g.micro`, `t4g.medium`, …); ignored for `neon`. */
  dbInstance: string;
  dbMultiAz: boolean;
  apiDesiredCount: number;
  apiCpu: number;
  apiMemory: number;
  runner: { cpu: number; memory: number; maxConcurrent: number };
  /**
   * GitHub repository allowed to assume the deploy role (`owner/name`). Override with
   * `-c githubRepo=owner/name` for a fork; the role then trusts `repo:<owner>/<name>`.
   */
  githubRepo: string;
  /**
   * Optional immutable OIDC subject prefix (`repo:<owner>@<owner id>/<repo>@<repo id>`), for a
   * repository that opted into immutable subjects; pass it with `-c githubOidcSubject=…`. Pinning
   * the numeric ids also stops a renamed or re-created repository taking over the role.
   */
  githubOidcSubject?: string;
  /** Deploy region (us-west-2 sits next to the Neon branch). Overrides the profile's default. */
  region: string;
}

const base = {
  region: "us-west-2",
  production: false,
  devLogin: false,
  apiCpu: 512,
  apiMemory: 1024,
  runner: { cpu: 1024, memory: 2048, maxConcurrent: 5 },
  githubRepo: "satya1395/starfield",
};

export const stages: Record<Stage, StageConfig> = {
  dev: {
    ...base,
    stage: "dev",
    natGateway: false,
    database: "neon",
    dbInstance: "t4g.micro",
    dbMultiAz: false,
    apiDesiredCount: 1,
  },
  staging: {
    ...base,
    stage: "staging",
    natGateway: true,
    database: "neon",
    dbInstance: "t4g.micro",
    dbMultiAz: false,
    apiDesiredCount: 1,
  },
  prod: {
    ...base,
    stage: "prod",
    production: true,
    natGateway: true,
    database: "neon",
    dbInstance: "t4g.medium",
    dbMultiAz: true,
    apiDesiredCount: 2,
    runner: { cpu: 2048, memory: 4096, maxConcurrent: 20 },
  },
  dedicated: {
    ...base,
    stage: "dedicated",
    production: true,
    natGateway: true,
    database: "rds",
    dbInstance: "t4g.medium",
    dbMultiAz: true,
    apiDesiredCount: 2,
    runner: { cpu: 2048, memory: 4096, maxConcurrent: 20 },
  },
};

/** Route 53 zone delegated from the parent domain. */
export const zoneName = (cfg: StageConfig) => cfg.dnsZone ?? "";
/** Site hostname: the zone apex. */
export const siteDomain = (cfg: StageConfig) => zoneName(cfg);
/** API origin hostname (the ALB) for a stage with a domain. */
export const apiDomain = (cfg: StageConfig) => `api.${siteDomain(cfg)}`;
