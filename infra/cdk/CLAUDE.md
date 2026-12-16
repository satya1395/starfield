# infra/cdk

AWS CDK v2 app for every stage. Map: [docs/code-map/infra-and-deploy.md](../../docs/code-map/infra-and-deploy.md).
Stack graph: [docs/generated/modules.md](../../docs/generated/modules.md#infracdk-stacks).
Procedures (deploying, secrets, stages): [docs/OPERATIONS.md](../../docs/OPERATIONS.md).

Do not run `cdk deploy`, `cdk diff` against a live stage, or `aws` commands that change anything
unless the user asked for that deploy. `pnpm test` here synthesizes; it does not touch AWS.

## Traps

- `cdk deploy --all` (and `pnpm cdk:deploy`, which is exactly that) is never safe on a live stage:
  every synth includes `starfield-shared-ecr` alongside the stage's secrets and ci
  stacks. Deploy by name with `--exclusively`.
- A new app secret key takes four edits, then a sync of every stage before the API deploys:
  `APP_SECRET_KEYS` in `lib/secrets-stack.ts`, the `value` object in `scripts/sync-app-secret.mjs`,
  `Env` in `apps/api/src/env.ts`, and `pnpm secrets:sync -- --stage <stage>`. A key missing from the
  secret JSON stops the API task at boot and the deploy rolls back. Deploying the secrets stack
  does not help: its template is stripped so CloudFormation cannot overwrite values.
- `scripts/drift-check.mjs` parses `APP_SECRET_KEYS` and `Env` from source text and keeps its own
  `IMAGE_REPOSITORIES` list. Keep those declarations as plain literals and rename in both places.
- The scheduler's tick is an EventBridge Scheduler schedule + VPC Lambda in the api stack,
  `rate(1 minute)` (30 s is not offered). Exactly one clock per stage: `SCHEDULER_IN_PROCESS=false`
  in the API task environment is what turns the in-process timer off, and the rollback flips it
  back *and* disables the schedule. `starfield/<stage>/scheduler-token` is generated like the runner
  token, so it is not an `APP_SECRET_KEYS` change and needs no sync.
- The api and runner stacks refer to each other by fixed names (`runnerFamily`, `runnerRoleNames`),
  not constructs; a construct reference between them creates a cycle. The deploy alarms stay in the
  api stack for the same reason (the service depends on them; observability depends on api).
- The ALB accepts traffic only with the `x-origin-verify` header, whose value is the api stack's
  `StackId`. New listener rules need that condition; recreating the api stack means redeploying web.
- The ALB security group admits only CloudFront's `com.amazonaws.global.cloudfront.origin-facing`
  prefix list and the VPC CIDR, and `addListener` is called with `open: false` so CDK adds no
  `0.0.0.0/0` rule back. `api.<zone>` no longer answers from a laptop; it times out.
- `starfield-<stage>-edge` (us-east-1) holds the CloudFront WebACL and must be deployed **before**
  `starfield-<stage>-web`, which reads the ACL ARN as a cross-region reference. The two managed rule
  groups are in count mode on purpose: docs/OPERATIONS.md "Edge protection".
- Deploys name image digests, never tags (`stageImage` throws on a tag). Without
  `-c imageDigest.<name>=sha256:…` CDK silently builds the image locally with Docker. CI builds keep
  `provenance: false` and `sbom: false` so the pushed digest is the image manifest.
- The web stack uploads whatever `apps/web/dist` is on this machine: run
  `pnpm --filter @starfield/web build` from the commit being deployed first.
- Do not flip `natGateway` or subnet masks on a live stage; it replaces the subnets under the ALB
  and the API service.
- A workspace package the API starts using needs its `COPY <pkg>/package.json` line in
  `apps/api/Dockerfile`.
- Synth and tests leave `cdk.out*` directories behind (gitignored); parallel deploys need
  `--output cdk.out.<stage>`.
