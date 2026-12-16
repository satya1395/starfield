#!/usr/bin/env node
/**
 * Nightly drift check: does what is deployed on a stage still match what this repo and
 * docs/OPERATIONS.md say it should be?
 *
 * Four checks, each independent and read-only:
 *
 *   images      the API service's running task definition and the runner task definition family
 *               reference ECR image digests that exist, live in the shared `starfield/*`
 *               repositories, and carry a commit tag that is an ancestor of `main`. A laptop
 *               build (`stageImage()` with no `-c imageDigest.*`, infra/cdk/lib/ecr-stack.ts)
 *               lands in a CDK asset repository with no commit tag and fails here.
 *   diff        `cdk diff` per app stack, `--exclusively`, with the same context the deploy uses
 *               and the digests found above, reports no changes.
 *   migrations  `drizzle.__drizzle_migrations` in the stage database matches the newest entry in
 *               packages/db/drizzle/meta/_journal.json. Needs a read-only connection string
 *               (`DRIFT_DATABASE_URL`); skipped, not failed, when it is absent.
 *   secret      `starfield/<stage>/app` carries every key the API needs. Key NAMES only: values
 *               are never read into the report, printed or compared.
 *
 * No new dependencies: AWS is reached through the `aws` CLI exactly as
 * `infra/cdk/scripts/sync-app-secret.mjs` does (infra/cdk has no @aws-sdk/* dependency), and the
 * Postgres client is the `pg` that packages/db already depends on.
 *
 * Locally, for the owner:
 *
 *   AWS_PROFILE=starfield node infra/cdk/scripts/drift-check.mjs --stage staging \
 *     --zone staging.example.com --database-url "postgresql://…read-only…"
 *
 * Exit code: 0 clean, 2 drift found, 1 the check itself could not run.
 */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------- arguments

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  // `--stacks ""` is a deliberate "none", so an empty value counts as given.
  const next = i >= 0 ? argv[i + 1] : undefined;
  return next !== undefined && !next.startsWith("--") ? next : fallback;
};
const has = (name) => argv.includes(`--${name}`);

const stage = flag("stage", "dev");
const zone = flag("zone", `${stage}.example.com`);
const region = flag(
  "region",
  process.env.AWS_REGION || process.env.CDK_DEFAULT_REGION || "us-west-2",
);
/**
 * App stacks, in the order docs/OPERATIONS.md deploys them. `-web` is off by default: its asset
 * hash comes from whatever `apps/web/dist` the checkout happens to hold, so diffing it here
 * reports the build, not the stage. Pass `--stacks api,runner,web` after a `pnpm build` from the
 * deployed commit if you want it.
 */
const stackKinds = flag("stacks", "api,runner")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const mainRef = flag("main-ref", "");
const databaseUrl =
  flag("database-url", "") ||
  process.env.DRIFT_DATABASE_URL ||
  process.env[`DRIFT_DATABASE_URL_${stage.toUpperCase()}`] ||
  "";
const outFile = flag("out", "");

if (has("help")) {
  console.log(
    [
      "usage: node infra/cdk/scripts/drift-check.mjs --stage <dev|staging|prod|dedicated> [options]",
      "",
      "  --zone <zone>          DNS zone passed as -c zone= (default <stage>.example.com)",
      "  --region <region>      AWS region (default $AWS_REGION or us-west-2)",
      "  --stacks a,b           app stacks to cdk diff (default api,runner; web needs a matching build)",
      "  --main-ref <ref>       ref the deployed commit must be an ancestor of (default origin/main)",
      "  --database-url <url>   read-only connection string; else $DRIFT_DATABASE_URL",
      "  --out <file>           also write the markdown report to this file",
      "",
      "exit 0 clean, 2 drift, 1 the check could not run",
    ].join("\n"),
  );
  process.exit(0);
}

const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();

// ---------------------------------------------------------------- helpers

/** The `aws` CLI, JSON out. Throws with the CLI's own stderr, which is the useful part. */
async function aws(args) {
  const { stdout } = await execFileAsync(
    "aws",
    [...args, "--region", region, "--output", "json", "--no-cli-pager"],
    { env: { ...process.env, AWS_PAGER: "" }, maxBuffer: 32 * 1024 * 1024 },
  );
  return stdout.trim() ? JSON.parse(stdout) : undefined;
}

/** A git command that is allowed to fail (unknown commit, shallow clone). */
function git(args) {
  try {
    // stderr is dropped: "Not a valid object name" is an expected answer here, not a failure.
    return execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

const code = (s) => `\`${s}\``;
const short = (digest) => (digest ? `${digest.slice(0, 14)}…` : "(none)");

/** Top-level keys of the first `name = z.object({ … })` in a TypeScript source file. */
function zodObjectKeys(source, name) {
  const start = source.indexOf(`${name} = z.object({`);
  if (start < 0) return [];
  let depth = 0;
  let i = source.indexOf("{", start);
  const body = [];
  for (; i < source.length; i++) {
    const ch = source[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) break;
    } else if (depth === 1) body.push(ch);
  }
  return [...body.join("").matchAll(/^\s*([A-Z][A-Z0-9_]*)\s*:/gm)].map((m) => m[1]);
}

/** The `export const NAME = [ "A", "B" ] as const;` list from a TypeScript source file. */
function stringArrayConst(source, name) {
  const m = new RegExp(`${name}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*as const`).exec(source);
  return m ? [...m[1].matchAll(/"([A-Z][A-Z0-9_]*)"/g)].map((x) => x[1]) : [];
}

// ---------------------------------------------------------------- check 1: images

const IMAGE_REPOSITORIES = { api: "starfield/api", runner: "starfield/runner" };
const COMMIT_TAG = /^[0-9a-f]{40}$/;

/** Physical ids of the api stack's ECS cluster and service (CDK names them, we do not). */
async function apiClusterAndService() {
  const { StackResources } = await aws([
    "cloudformation",
    "describe-stack-resources",
    "--stack-name",
    `starfield-${stage}-api`,
  ]);
  const pick = (type) =>
    StackResources.find((r) => r.ResourceType === type)?.PhysicalResourceId ?? "";
  const service = pick("AWS::ECS::Service");
  return {
    cluster: pick("AWS::ECS::Cluster"),
    // The service's physical id is its ARN; `describe-services` takes either.
    service,
  };
}

/** `[repositoryName, digest]` of an ECS container image reference, or nulls when it is not a digest. */
function parseImage(image) {
  const m = /^(?:[^/]+\/)?(.+)@(sha256:[a-f0-9]{64})$/.exec(image ?? "");
  if (!m) return { repository: undefined, digest: undefined };
  return { repository: m[1], digest: m[2] };
}

async function checkImages() {
  const findings = [];
  const rows = [];
  const digests = {};

  const deployed = {};
  const { cluster, service } = await apiClusterAndService();
  if (!cluster || !service) {
    return {
      status: "error",
      summary: `no ECS cluster/service in starfield-${stage}-api`,
      details: `Could not find an \`AWS::ECS::Cluster\` and \`AWS::ECS::Service\` in stack \`starfield-${stage}-api\`. Has the stage been deployed?`,
      digests,
    };
  }
  const { services } = await aws([
    "ecs",
    "describe-services",
    "--cluster",
    cluster,
    "--services",
    service,
  ]);
  const primary = services?.[0]?.deployments?.find((d) => d.status === "PRIMARY");
  if (!primary) {
    return {
      status: "error",
      summary: "the API service has no PRIMARY deployment",
      details: `\`${service}\` reported no PRIMARY deployment; the service may be mid-rollback.`,
      digests,
    };
  }
  deployed.api = { source: `service ${services[0].serviceName}`, taskDef: primary.taskDefinition };
  // The runner has no service: the API launches the latest revision of the family.
  deployed.runner = {
    source: "task definition family",
    taskDef: `starfield-${stage}-runner`,
  };

  for (const [name, info] of Object.entries(deployed)) {
    const { taskDefinition } = await aws([
      "ecs",
      "describe-task-definition",
      "--task-definition",
      info.taskDef,
    ]);
    const revision = `${taskDefinition.family}:${taskDefinition.revision}`;
    const container =
      taskDefinition.containerDefinitions.find((c) => parseImage(c.image).repository) ??
      taskDefinition.containerDefinitions[0];
    const { repository, digest } = parseImage(container?.image);

    if (!digest) {
      rows.push(`| ${name} | ${revision} | — | not a digest | — |`);
      findings.push(
        `**${name}** runs ${code(container?.image ?? "(no image)")}, which is not a digest reference. Deploys must name digests (\`-c imageDigest.${name}=sha256:…\`); without one \`stageImage()\` builds the image on the machine that ran \`cdk deploy\`.`,
      );
      continue;
    }
    digests[name] = digest;
    if (repository !== IMAGE_REPOSITORIES[name]) {
      rows.push(`| ${name} | ${revision} | ${short(digest)} | wrong repository | — |`);
      findings.push(
        `**${name}** pulls from ${code(repository)}, not the shared ${code(IMAGE_REPOSITORIES[name])}. A \`cdk-*-container-assets-*\` repository means the image was built locally and pushed by the CDK asset publisher, not by CI.`,
      );
      continue;
    }

    let tags = [];
    try {
      const described = await aws([
        "ecr",
        "describe-images",
        "--repository-name",
        IMAGE_REPOSITORIES[name],
        "--image-ids",
        `imageDigest=${digest}`,
      ]);
      tags = described.imageDetails?.[0]?.imageTags ?? [];
    } catch (err) {
      rows.push(`| ${name} | ${revision} | ${short(digest)} | not in ECR | — |`);
      findings.push(
        `**${name}**'s digest ${code(digest)} is not in ${code(IMAGE_REPOSITORIES[name])}: ${String(err.message).split("\n")[0]}. The lifecycle rule keeps the last 50 images; an expired image cannot be redeployed.`,
      );
      continue;
    }

    const commit = tags.find((t) => COMMIT_TAG.test(t));
    if (!commit) {
      rows.push(`| ${name} | ${revision} | ${short(digest)} | no commit tag | — |`);
      findings.push(
        `**${name}**'s image is tagged ${tags.length ? tags.map(code).join(", ") : "(untagged)"} — no 40-character commit SHA. The \`images\` job in \`ci.yml\` always tags with \`github.sha\`, so this image did not come from CI.`,
      );
      continue;
    }
    const known = git(["cat-file", "-e", `${commit}^{commit}`]) !== undefined;
    if (!known) {
      rows.push(
        `| ${name} | ${revision} | ${short(digest)} | ${code(commit.slice(0, 8))} | unknown |`,
      );
      findings.push(
        `**${name}** is tagged with commit ${code(commit)}, which this checkout does not have. Fetch with full history (\`fetch-depth: 0\`) before trusting this line.`,
      );
      continue;
    }
    const ref = mainRef || (git(["rev-parse", "--verify", "origin/main"]) ? "origin/main" : "main");
    const ancestor = (() => {
      try {
        execFileSync("git", ["merge-base", "--is-ancestor", commit, ref], {
          cwd: repoRoot,
          stdio: "ignore",
        });
        return true;
      } catch {
        return false;
      }
    })();
    rows.push(
      `| ${name} | ${revision} | ${short(digest)} | ${code(commit.slice(0, 8))} | ${ancestor ? `on ${ref}` : "**not on main**"} |`,
    );
    if (!ancestor)
      findings.push(
        `**${name}** runs commit ${code(commit)}, which is not an ancestor of ${code(ref)}. Either the stage is ahead of \`main\`, or it was deployed from a branch.`,
      );
  }

  const table = [
    "| Image | Task definition | Digest | Commit tag | Ancestry |",
    "|---|---|---|---|---|",
    ...rows,
  ].join("\n");
  return {
    status: findings.length ? "drift" : "ok",
    summary: findings.length
      ? `${findings.length} image(s) not traceable to a commit on main`
      : "both images are CI-built and on main",
    details: findings.length ? `${table}\n\n${findings.map((f) => `- ${f}`).join("\n")}` : table,
    digests,
  };
}

// ---------------------------------------------------------------- check 2: cdk diff

async function checkDiff(digests) {
  if (!digests.api || !digests.runner)
    return {
      status: "skipped",
      summary: "no deployed digests to diff against",
      details:
        "The image check could not name both digests, so `cdk diff` would compare against a local build and report noise. Fix the image check first.",
    };

  const context = [
    "-c",
    `stage=${stage}`,
    "-c",
    `zone=${zone}`,
    "-c",
    `imageDigest.api=${digests.api}`,
    "-c",
    `imageDigest.runner=${digests.runner}`,
  ];

  const sections = [];
  let drifted = 0;
  for (const kind of stackKinds) {
    const name = `starfield-${stage}-${kind}`;
    let output = "";
    let failed = false;
    try {
      const { stdout, stderr } = await execFileAsync(
        "pnpm",
        ["--filter", "@starfield/cdk", "exec", "cdk", "diff", name, "--exclusively", ...context],
        { cwd: repoRoot, maxBuffer: 32 * 1024 * 1024 },
      );
      output = `${stdout}\n${stderr}`;
    } catch (err) {
      output = `${err.stdout ?? ""}\n${err.stderr ?? err.message}`;
      failed = true;
    }
    // cdk prints progress and "number of stacks with differences: N" on stderr; the only line
    // that means "clean" is this one, per stack.
    const clean = /There were no differences/.test(output);
    if (clean && !failed) {
      sections.push(`- ${code(name)}: no differences`);
      continue;
    }
    drifted++;
    const body = output
      .split("\n")
      .filter((l) => l.trim() && !/^\s*(Including dependencies|Bundling|✨|Synthesis time)/.test(l))
      .slice(-120)
      .join("\n");
    sections.push(
      `- ${code(name)}: ${failed ? "**cdk diff failed**" : "**differences**"}\n\n<details><summary>${name}</summary>\n\n\`\`\`\n${body}\n\`\`\`\n\n</details>`,
    );
  }

  return {
    status: drifted ? "drift" : "ok",
    summary: drifted
      ? `${drifted} of ${stackKinds.length} app stack(s) differ from the repo`
      : `${stackKinds.length} app stack(s) match the repo`,
    details: [
      `Context: ${code(`-c stage=${stage} -c zone=${zone}`)} with the deployed digests, ${code("--exclusively")}, one stack at a time.`,
      "",
      ...sections,
    ].join("\n"),
  };
}

// ---------------------------------------------------------------- check 3: migrations

function journalEntries() {
  const path = join(repoRoot, "packages/db/drizzle/meta/_journal.json");
  return JSON.parse(readFileSync(path, "utf8")).entries ?? [];
}

async function checkMigrations() {
  const entries = journalEntries();
  const newest = entries[entries.length - 1];
  if (!databaseUrl)
    return {
      status: "skipped",
      summary: "no read-only DATABASE_URL for this stage",
      details: [
        `The repo's \`NEON_API_KEY\` is scoped to the dev project (docs/OPERATIONS.md), so this check does not create a branch: it reads \`drizzle.__drizzle_migrations\` over a connection string the owner supplies.`,
        "",
        `Add a repository secret ${code(`DRIFT_DATABASE_URL_${stage.toUpperCase()}`)} holding a **read-only** connection string for the ${stage} database, or pass ${code("--database-url")} locally.`,
        "",
        `Newest migration in the repo: ${code(newest?.tag ?? "(none)")}.`,
      ].join("\n"),
    };

  const dbRequire = createRequire(pathToFileURL(join(repoRoot, "packages/db/package.json")));
  // `pg` is a dependency of packages/db, resolved from there rather than added to infra/cdk.
  let pgPath;
  try {
    pgPath = dbRequire.resolve("pg");
  } catch {
    throw new Error("`pg` is not installed — run `pnpm install` before the migrations check");
  }
  const pg = await import(pathToFileURL(pgPath).href);
  const Client = pg.default?.Client ?? pg.Client;
  const client = new Client({
    connectionString: databaseUrl,
    application_name: "starfield-drift-check",
  });
  await client.connect();
  let applied;
  try {
    const { rows } = await client.query(
      "select count(*)::int as count, max(created_at)::bigint as newest from drizzle.__drizzle_migrations",
    );
    applied = rows[0];
  } finally {
    await client.end();
  }

  const appliedCount = Number(applied?.count ?? 0);
  const appliedWhen = applied?.newest === null ? undefined : Number(applied.newest);
  const pending = entries.filter((e) => appliedWhen === undefined || e.when > appliedWhen);
  const ahead = appliedCount > entries.length;
  // The newest row can be present while an older one is missing: then only the count tells.
  const missing = !pending.length && appliedCount < entries.length;

  const table = [
    "| | Count | Newest |",
    "|---|---|---|",
    `| repo journal | ${entries.length} | ${code(newest?.tag ?? "—")} (${newest?.when ?? "—"}) |`,
    `| database | ${appliedCount} | ${appliedWhen ?? "—"} |`,
  ].join("\n");

  if (!pending.length && !ahead && !missing)
    return { status: "ok", summary: `up to date on ${newest?.tag}`, details: table };

  const notes = [];
  if (pending.length)
    notes.push(
      `Not applied yet: ${pending.map((e) => code(e.tag)).join(", ")}. Migrate with \`DATABASE_URL=<owner url> pnpm db:migrate\` — and mind the reversed order for the drop migrations noted in docs/OPERATIONS.md.`,
    );
  if (missing)
    notes.push(
      `The database has ${appliedCount} applied migrations but the repo's journal has ${entries.length}, and the newest is applied: a row for an older migration is missing. Compare \`drizzle.__drizzle_migrations\` with \`packages/db/drizzle/meta/_journal.json\` before migrating again.`,
    );
  if (ahead)
    notes.push(
      `The database has ${appliedCount} applied migrations but the repo's journal has ${entries.length}. Something was applied that is not on this branch.`,
    );
  return {
    status: "drift",
    summary: pending.length
      ? `${pending.length} migration(s) not applied`
      : missing
        ? `${entries.length - appliedCount} older migration row(s) missing`
        : "database is ahead of the repo",
    details: `${table}\n\n${notes.map((n) => `- ${n}`).join("\n")}`,
  };
}

// ---------------------------------------------------------------- check 4: secret keys

async function checkSecretKeys() {
  const secretId = `starfield/${stage}/app`;
  const expected = stringArrayConst(
    readFileSync(join(repoRoot, "infra/cdk/lib/secrets-stack.ts"), "utf8"),
    "APP_SECRET_KEYS",
  );
  const envKeys = zodObjectKeys(readFileSync(join(repoRoot, "apps/api/src/env.ts"), "utf8"), "Env");
  if (!expected.length || !envKeys.length)
    return {
      status: "error",
      summary: "could not read the expected key list",
      details:
        "Failed to parse `APP_SECRET_KEYS` from `infra/cdk/lib/secrets-stack.ts` or the `Env` schema from `apps/api/src/env.ts`.",
    };

  const described = await aws(["secretsmanager", "describe-secret", "--secret-id", secretId]);
  // Values are parsed only to take Object.keys of them; nothing below touches a value.
  const value = await aws(["secretsmanager", "get-secret-value", "--secret-id", secretId]);
  let present;
  try {
    present = Object.keys(JSON.parse(value.SecretString));
  } catch {
    return {
      status: "drift",
      summary: `${secretId} is not JSON`,
      details: `The API maps every key with \`Secret.fromSecretsManager(secret, key)\`, which needs a flat JSON object. Re-run \`pnpm secrets:sync -- --stage ${stage}\`.`,
    };
  }

  // The keys the API's own schema knows about and the stage secret is supposed to carry.
  const required = expected.filter((k) => envKeys.includes(k));
  const missing = required.filter((k) => !present.includes(k));
  const notInSchema = expected.filter((k) => !envKeys.includes(k));
  // `SEED` is the generateStringKey CloudFormation used when the secret was created.
  const extra = present.filter((k) => !expected.includes(k) && k !== "SEED");

  const lines = [
    `Secret ${code(secretId)}, last changed ${described.LastChangedDate ?? "unknown"}. Key names only — no value is read into this report.`,
    "",
    `- expected (\`APP_SECRET_KEYS\`): ${expected.length} · required by \`env.ts\`: ${required.length} · present: ${present.length}`,
  ];
  if (missing.length)
    lines.push(
      `- **missing: ${missing.map(code).join(", ")}** — an ECS task whose secret JSON lacks a mapped key fails to start and the deploy rolls back. Run \`pnpm secrets:sync -- --stage ${stage}\`.`,
    );
  if (notInSchema.length)
    lines.push(
      `- in \`APP_SECRET_KEYS\` but not in the API's \`Env\` schema: ${notInSchema.map(code).join(", ")}`,
    );
  if (extra.length)
    lines.push(`- in the secret but not in \`APP_SECRET_KEYS\`: ${extra.map(code).join(", ")}`);

  return {
    status: missing.length || notInSchema.length ? "drift" : "ok",
    summary: missing.length
      ? `${missing.length} key(s) missing from ${secretId}`
      : notInSchema.length
        ? "the secret's key list has drifted from env.ts"
        : "every required key is present",
    details: lines.join("\n"),
  };
}

// ---------------------------------------------------------------- run

const ICON = { ok: "✅", drift: "⚠️", skipped: "⏭️", error: "❌" };

async function run(name, fn) {
  try {
    return { name, ...(await fn()) };
  } catch (err) {
    return {
      name,
      status: "error",
      summary: "the check could not run",
      details: `\`\`\`\n${String(err.stderr || err.message)
        .trim()
        .slice(0, 4000)}\n\`\`\``,
    };
  }
}

const now = new Date().toISOString().replace("T", " ").slice(0, 16);
const results = [];
const images = await run("images", checkImages);
results.push(images);
results.push(await run("cdk diff", () => checkDiff(images.digests ?? {})));
results.push(await run("migrations", checkMigrations));
results.push(await run("secret keys", checkSecretKeys));

const bad = results.filter((r) => r.status === "drift" || r.status === "error");
const report = [
  `## Drift check — ${stage} — ${now} UTC`,
  "",
  bad.length
    ? `**${bad.length} of ${results.length} checks need attention.**`
    : `**Clean.** All ${results.length} checks match the repo and docs/OPERATIONS.md.`,
  "",
  "| Check | Result | Summary |",
  "|---|---|---|",
  ...results.map((r) => `| ${r.name} | ${ICON[r.status]} ${r.status} | ${r.summary} |`),
  "",
  ...results.flatMap((r) => [`### ${ICON[r.status]} ${r.name}`, "", r.details, ""]),
  `<sub>\`node infra/cdk/scripts/drift-check.mjs --stage ${stage} --zone ${zone}\` · region ${region} · stacks ${stackKinds.join(", ")}</sub>`,
].join("\n");

console.log(report);
if (outFile) writeFileSync(resolve(process.cwd(), outFile), `${report}\n`);
if (process.env.GITHUB_STEP_SUMMARY && existsSync(process.env.GITHUB_STEP_SUMMARY))
  writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`, { flag: "a" });
process.exit(bad.length ? 2 : 0);
