import { CfnOutput, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import { Repository, TagMutability } from "aws-cdk-lib/aws-ecr";
import { type AssetImageProps, ContainerImage } from "aws-cdk-lib/aws-ecs";
import type { Construct } from "constructs";

/** Images CI builds once per commit and every stage deploys by digest (docs/RELEASES.md). */
export const imageRepositories = { api: "starfield/api", runner: "starfield/runner" } as const;
export type ImageName = keyof typeof imageRepositories;

/** The shared stack's id: one per account/region, not per stage. */
export const sharedEcrStackId = "starfield-shared-ecr";

/** Tag prefix of an image a stage was released with (`.github/scripts/tag-release.sh`). */
export const RELEASE_TAG_PREFIX = "release-";

/**
 * ECR repositories shared by every stage in the account. Tags are immutable (a commit SHA names
 * one image forever), images are scanned on push, and the last 50 builds are kept. Released
 * images are kept by a rule of their own: a stage that stays on a release while 50 newer builds
 * are pushed must still be able to start a task from it. Retained: deleting the stack must never
 * delete an image a stage is running.
 */
export class EcrStack extends Stack {
  readonly repositories: Record<ImageName, Repository>;

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);
    const repo = (name: ImageName, logicalId: string) => {
      const r = new Repository(this, logicalId, {
        repositoryName: imageRepositories[name],
        imageTagMutability: TagMutability.IMMUTABLE,
        imageScanOnPush: true,
        // An image matched by the first rule is never expired by the second.
        lifecycleRules: [
          {
            rulePriority: 1,
            description: "Keep the last 100 released images",
            tagPrefixList: [RELEASE_TAG_PREFIX],
            maxImageCount: 100,
          },
          { rulePriority: 2, description: "Keep the last 50 images", maxImageCount: 50 },
        ],
        removalPolicy: RemovalPolicy.RETAIN,
      });
      new CfnOutput(this, `${logicalId}RepositoryUri`, { value: r.repositoryUri });
      return r;
    };
    this.repositories = { api: repo("api", "Api"), runner: repo("runner", "Runner") };
  }
}

const DIGEST = /^sha256:[a-f0-9]{64}$/;

/**
 * The container image for `name`: the CI-built image by digest when `-c imageDigest.<name>=sha256:…`
 * is given, otherwise a local Docker build (`fromAsset`, laptop and dev deploys as before).
 * `fromEcrRepository` renders a digest as `<repo>@sha256:…` and grants the task's execution role
 * pull on the repository (plus `ecr:GetAuthorizationToken`).
 */
export function stageImage(
  scope: Construct,
  name: ImageName,
  asset: { directory: string } & AssetImageProps,
): ContainerImage {
  const digest = scope.node.tryGetContext(`imageDigest.${name}`) as string | undefined;
  if (!digest) {
    const { directory, ...props } = asset;
    return ContainerImage.fromAsset(directory, props);
  }
  if (!DIGEST.test(digest))
    throw new Error(
      `imageDigest.${name} must be an image digest (sha256:<64 hex>), got "${digest}". Deploys name digests, never tags.`,
    );
  const repository = Repository.fromRepositoryName(
    scope,
    `${name[0]?.toUpperCase()}${name.slice(1)}Repository`,
    imageRepositories[name],
  );
  return ContainerImage.fromEcrRepository(repository, digest);
}
