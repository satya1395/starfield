#!/usr/bin/env bash
# Tags the images a stage was just released with, so the repositories' lifecycle rule keeps them
# however many newer builds are pushed (infra/cdk/lib/ecr-stack.ts). Tags are immutable, so the
# tag names the stage and the commit; tagging the same release twice is not an error.
#   ./.github/scripts/tag-release.sh <stage> <sha> <api digest> <runner digest>
set -euo pipefail
stage="${1:?stage}" sha="${2:?commit sha}" api="${3:?api digest}" runner="${4:?runner digest}"
tag="release-$stage-$sha"

tag_one() {
  local repo="$1" digest="$2" manifest media out
  manifest=$(aws ecr batch-get-image --repository-name "$repo" --image-ids imageDigest="$digest" \
    --query 'images[0].imageManifest' --output text)
  media=$(aws ecr batch-get-image --repository-name "$repo" --image-ids imageDigest="$digest" \
    --query 'images[0].imageManifestMediaType' --output text)
  if out=$(aws ecr put-image --repository-name "$repo" --image-tag "$tag" \
    --image-manifest "$manifest" --image-manifest-media-type "$media" 2>&1 >/dev/null); then
    echo "$repo@$digest tagged $tag"
  elif grep -q "ImageAlreadyExistsException" <<< "$out"; then
    echo "$repo@$digest already tagged $tag"
  else
    echo "$out" >&2
    return 1
  fi
}

tag_one starfield/api "$api"
tag_one starfield/runner "$runner"
