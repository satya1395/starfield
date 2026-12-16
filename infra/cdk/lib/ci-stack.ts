import { CfnOutput, Duration, Stack, type StackProps } from "aws-cdk-lib";
import { Repository } from "aws-cdk-lib/aws-ecr";
import {
  OpenIdConnectPrincipal,
  OpenIdConnectProvider,
  PolicyStatement,
  Role,
} from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";
import type { StageConfig } from "./config";
import { imageRepositories } from "./ecr-stack";

/**
 * GitHub Actions deploys with short-lived OIDC credentials: the role may assume the CDK
 * bootstrap roles, which is all `cdk deploy` needs, and push to the shared image repositories.
 * One provider per AWS account.
 */
export class CiStack extends Stack {
  readonly deployRole: Role;

  constructor(scope: Construct, id: string, cfg: StageConfig, props?: StackProps) {
    super(scope, id, props);
    const provider = new OpenIdConnectProvider(this, "GitHub", {
      url: "https://token.actions.githubusercontent.com",
      clientIds: ["sts.amazonaws.com"],
    });
    this.deployRole = new Role(this, "DeployRole", {
      roleName: `starfield-${cfg.stage}-github-deploy`,
      maxSessionDuration: Duration.hours(2),
      assumedBy: new OpenIdConnectPrincipal(provider, {
        StringEquals: { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" },
        StringLike: {
          // The name-based subject always; the immutable one too when the repository opted into
          // immutable subjects (`-c githubOidcSubject=`), since its tokens then carry only that form.
          "token.actions.githubusercontent.com:sub": [
            ...(cfg.githubOidcSubject
              ? [
                  `${cfg.githubOidcSubject}:ref:refs/heads/main`,
                  `${cfg.githubOidcSubject}:environment:*`,
                ]
              : []),
            `repo:${cfg.githubRepo}:ref:refs/heads/main`,
            `repo:${cfg.githubRepo}:environment:*`,
          ],
        },
      }),
    });
    // `cdk deploy` does all its work through the account's bootstrap roles, which are per account
    // and not per stage: this one statement is why the dev role can deploy `starfield-staging-*`
    // too (release.yml), and why staging needs no role of its own until stages get
    // their own accounts. No stage-scoped statement is needed or possible here.
    this.deployRole.addToPolicy(
      new PolicyStatement({
        actions: ["sts:AssumeRole"],
        resources: [`arn:aws:iam::${this.account}:role/cdk-*`],
      }),
    );
    // CI builds the API and runner images once per commit and pushes them to the shared
    // repositories (ecr-stack.ts); DescribeImages lets a re-run reuse an already pushed tag.
    for (const [name, repositoryName] of Object.entries(imageRepositories)) {
      const repository = Repository.fromRepositoryName(this, `${name}Repository`, repositoryName);
      repository.grantPullPush(this.deployRole);
      repository.grant(this.deployRole, "ecr:DescribeImages");
    }
    // The nightly drift check (drift.yml) runs under this role and only reads: which task
    // definition each service runs, what the stack resources are, and which KEYS the app secret
    // holds (names are compared, values never leave the script). Every stage's resources, because
    // staging has no role of its own yet (one OIDC provider per account).
    this.deployRole.addToPolicy(
      new PolicyStatement({
        actions: [
          "cloudformation:DescribeStackResources",
          "cloudformation:DescribeStacks",
          "ecs:DescribeServices",
          "ecs:DescribeTaskDefinition",
          "ecs:ListTaskDefinitions",
          "ecs:ListServices",
          "ecs:ListClusters",
        ],
        resources: ["*"],
      }),
    );
    this.deployRole.addToPolicy(
      new PolicyStatement({
        actions: ["secretsmanager:DescribeSecret", "secretsmanager:GetSecretValue"],
        resources: [
          `arn:aws:secretsmanager:${this.region}:${this.account}:secret:starfield/*/app-*`,
        ],
      }),
    );
    new CfnOutput(this, "DeployRoleArn", { value: this.deployRole.roleArn });
  }
}
