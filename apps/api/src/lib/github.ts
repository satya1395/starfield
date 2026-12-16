import { createHmac, createSign, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { DbtProbe, GithubRepo, GithubRepoPage } from "@starfield/contracts";
import { HTTPException } from "hono/http-exception";
import { env } from "../env";
import { metric } from "./metrics";

/**
 * Everything that talks to GitHub (docs/GITHUB-APP.md). Routes never call `fetch` themselves.
 *
 * The trust chain: our App private key signs a 9-minute JWT, GitHub trades it for an hourly
 * installation token, and a per-run token narrows that to one repository, read-only. No token is
 * ever written to Postgres or logged; installation tokens live in this process's memory only.
 */

const API = "https://api.github.com";

/** The single seam tests replace, so no test ever reaches the network. */
let githubFetch: typeof fetch = (input, init) => fetch(input, init);

export function setGithubFetchForTests(fn: typeof fetch): void {
  githubFetch = fn;
}

// --- credentials -----------------------------------------------------------

/**
 * The App's PEM: the base64 the stage secret carries, else the gitignored file named by
 * GITHUB_APP_PRIVATE_KEY_FILE (resolved from the repo root like RUNNER_SECRETS_FILE).
 */
function privateKey(): string {
  if (env.GITHUB_APP_PRIVATE_KEY_B64)
    return Buffer.from(env.GITHUB_APP_PRIVATE_KEY_B64, "base64").toString("utf8");
  if (env.GITHUB_APP_PRIVATE_KEY_FILE)
    return readFileSync(resolve(process.cwd(), "../..", env.GITHUB_APP_PRIVATE_KEY_FILE), "utf8");
  throw new HTTPException(400, {
    message: "GitHub is not configured for this stage (no App private key).",
  });
}

const b64url = (b: Buffer | string) =>
  (Buffer.isBuffer(b) ? b : Buffer.from(b)).toString("base64url");

/** RS256 App JWT: `iss` is the App id, backdated 60 s for clock skew, valid nine minutes. */
export function appJwt(now = Date.now()): string {
  if (!env.GITHUB_APP_ID)
    throw new HTTPException(400, {
      message: "GitHub is not configured for this stage (no App id).",
    });
  const seconds = Math.floor(now / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({ iat: seconds - 60, exp: seconds + 9 * 60, iss: env.GITHUB_APP_ID }),
  );
  const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(privateKey());
  return `${header}.${payload}.${b64url(signature)}`;
}

// --- signed state ----------------------------------------------------------

const STATE_TTL_MS = 10 * 60_000;

const stateMac = (payload: string) =>
  createHmac("sha256", env.SESSION_SECRET).update(payload).digest("base64url");

/**
 * The install link's ticket: the only place a workspace can be named on GitHub's redirect back,
 * and it arrives through the user's browser, so it is signed and short-lived.
 */
export function signedState(workspaceId: string, now = Date.now()): string {
  const payload = b64url(
    JSON.stringify({
      workspaceId,
      nonce: randomBytes(9).toString("base64url"),
      exp: now + STATE_TTL_MS,
    }),
  );
  return `${payload}.${stateMac(payload)}`;
}

/** The workspace the state names, or null when it is missing, tampered with or expired. */
export function verifyState(state: string | undefined, now = Date.now()): string | null {
  if (!state) return null;
  const dot = state.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = state.slice(0, dot);
  const a = Buffer.from(state.slice(dot + 1));
  const b = Buffer.from(stateMac(payload));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      workspaceId?: unknown;
      exp?: unknown;
    };
    if (typeof parsed.workspaceId !== "string" || typeof parsed.exp !== "number") return null;
    if (parsed.exp < now) return null;
    return parsed.workspaceId;
  } catch {
    return null;
  }
}

/**
 * Whether an installation can be connected on this stage. The App's OAuth client is part of it:
 * without it nobody can prove that an installation is theirs, and the callback refuses them all.
 */
const canConnect = () =>
  Boolean(env.GITHUB_APP_SLUG && env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET);

/** Where "Install GitHub App" goes; null when no installation can be connected on this stage. */
export function installUrl(workspaceId: string): string | null {
  if (!canConnect()) return null;
  return `https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new?state=${signedState(workspaceId)}`;
}

/**
 * What the Install button links to: our own start route, which sets the state in a cookie as
 * well as on GitHub's URL before redirecting. When the App is already installed on the account,
 * GitHub sends the browser to its configure page and drops `state`; after Save it redirects to
 * the Setup URL (with "Redirect on update" ticked on the App) carrying only `installation_id`,
 * and the cookie is how the callback still knows the workspace.
 */
export function installStartUrl(workspaceSlug: string): string | null {
  if (!canConnect()) return null;
  return `/api/github/install?workspace=${encodeURIComponent(workspaceSlug)}`;
}

// --- the REST calls --------------------------------------------------------

interface GithubError {
  message?: string;
}

/**
 * One request. Everything GitHub refuses becomes an HTTPException carrying GitHub's own message:
 * 401/403/404 all mean "not reachable through this installation" to a user, and a rate limit
 * becomes a 429 naming when it lifts.
 */
async function call<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const { token, ...rest } = init;
  const res = await githubFetch(path.startsWith("http") ? path : `${API}${path}`, {
    ...rest,
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "starfield",
      "x-github-api-version": "2022-11-28",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(rest.body ? { "content-type": "application/json" } : {}),
      ...(rest.headers as Record<string, string> | undefined),
    },
  });
  lastRateLimitRemaining = Number(res.headers.get("x-ratelimit-remaining") ?? Number.NaN);
  if (res.ok) return (await res.json()) as T;
  let message = `GitHub returned ${res.status}`;
  try {
    message = ((await res.json()) as GithubError).message || message;
  } catch {}
  const remaining = res.headers.get("x-ratelimit-remaining");
  if (res.status === 403 && remaining === "0") {
    const reset = Number(res.headers.get("x-ratelimit-reset") ?? 0);
    const when = reset ? new Date(reset * 1000).toISOString() : "shortly";
    throw new HTTPException(429, { message: `GitHub rate limit reached; it resets at ${when}.` });
  }
  if (res.status === 401 || res.status === 403 || res.status === 404)
    throw new HTTPException(400, {
      message: `${message} — not reachable through the installation`,
    });
  throw new HTTPException(502, { message });
}

// --- installation tokens ---------------------------------------------------

interface TokenResponse {
  token: string;
  expires_at: string;
}

/**
 * `x-ratelimit-remaining` from the last GitHub response, whichever call it was. GitHub sends it on
 * every response; `call` returns only the parsed body, so this is where the header survives.
 * NaN until the first call (the fake in tests may send no headers at all).
 */
let lastRateLimitRemaining = Number.NaN;

/** Tokens live here and nowhere else, keyed by installation + the scope they were narrowed to. */
const tokens = new Map<string, { token: string; expiresAt: number }>();
const TOKEN_SKEW_MS = 60_000;

export interface TokenScope {
  repositories?: string[];
  permissions?: Record<string, string>;
}

/** An installation token, minted as the App and cached until a minute before it expires. */
export async function installationToken(
  installationId: number,
  scope: TokenScope = {},
): Promise<string> {
  const key = `${installationId}:${JSON.stringify(scope)}`;
  const hit = tokens.get(key);
  if (hit && hit.expiresAt - TOKEN_SKEW_MS > Date.now()) return hit.token;
  const body: Record<string, unknown> = {};
  if (scope.repositories?.length) body.repositories = scope.repositories;
  if (scope.permissions) body.permissions = scope.permissions;
  const out = await call<TokenResponse>(`/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    token: appJwt(),
    body: JSON.stringify(body),
  });
  tokens.set(key, {
    token: out.token,
    expiresAt: Date.parse(out.expires_at) || Date.now() + 60_000,
  });
  // The App's own budget, sampled where it is cheapest to see: a mint is not cached, so this is
  // one data point per token rather than one per GitHub call.
  if (Number.isFinite(lastRateLimitRemaining))
    metric("GithubRateLimitRemaining", lastRateLimitRemaining);
  return out.token;
}

/** A clone token for one repository, read-only, for at most an hour. Never stored. */
export function cloneToken(installationId: number, repoFullName: string): Promise<string> {
  const name = repoFullName.split("/")[1] ?? repoFullName;
  return installationToken(installationId, {
    repositories: [name],
    permissions: { contents: "read" },
  });
}

/** Forgets cached tokens for an installation (deleted or suspended). */
export function forgetInstallationTokens(installationId: number): void {
  for (const key of tokens.keys()) if (key.startsWith(`${installationId}:`)) tokens.delete(key);
}

export interface InstallationInfo {
  installationId: number;
  accountLogin: string;
  accountType: "Organization" | "User";
  repositorySelection: "all" | "selected";
  suspendedAt: Date | null;
}

interface InstallationResponse {
  id: number;
  account?: { login?: string; type?: string } | null;
  repository_selection?: string;
  suspended_at?: string | null;
}

/** What GitHub says about an installation, read as the App (no installation token needed). */
export async function getInstallation(installationId: number): Promise<InstallationInfo> {
  const raw = await call<InstallationResponse>(`/app/installations/${installationId}`, {
    token: appJwt(),
  });
  return {
    installationId: raw.id ?? installationId,
    accountLogin: raw.account?.login ?? "",
    accountType: raw.account?.type === "User" ? "User" : "Organization",
    repositorySelection: raw.repository_selection === "all" ? "all" : "selected",
    suspendedAt: raw.suspended_at ? new Date(raw.suspended_at) : null,
  };
}

const MAX_PAGES = 5;

// --- the user who came back from GitHub ---------------------------------------

/**
 * Trades the one-time `code` GitHub put on the post-install redirect for a user token. The
 * token answers one question (below) and is never stored: the product signs users in with
 * WorkOS, never with GitHub.
 */
export async function exchangeUserCode(code: string): Promise<string> {
  if (!env.GITHUB_APP_CLIENT_ID || !env.GITHUB_APP_CLIENT_SECRET)
    throw new HTTPException(400, { message: "GitHub OAuth is not configured for this stage." });
  const out = await call<{ access_token?: string; error?: string; error_description?: string }>(
    "https://github.com/login/oauth/access_token",
    {
      method: "POST",
      body: JSON.stringify({
        client_id: env.GITHUB_APP_CLIENT_ID,
        client_secret: env.GITHUB_APP_CLIENT_SECRET,
        code,
      }),
    },
  );
  if (!out.access_token)
    throw new HTTPException(400, {
      message: `GitHub did not accept the sign-in code (${out.error_description ?? out.error ?? "no token"})`,
    });
  return out.access_token;
}

/** Installations of this App that the user behind `userToken` belongs to. */
export async function userInstallations(
  userToken: string,
): Promise<{ id: number; account: string }[]> {
  const found: { id: number; account: string }[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const out = await call<{
      total_count?: number;
      installations?: { id: number; account?: { login?: string } | null }[];
    }>(`/user/installations?per_page=100&page=${page}`, { token: userToken });
    const list = out.installations ?? [];
    for (const i of list) found.push({ id: i.id, account: i.account?.login ?? "" });
    if (list.length < 100) break;
  }
  return found;
}

/**
 * Whether the user behind `userToken` can access `installationId`. This is the check
 * that stops an admin of one workspace from claiming another account's installation by guessing
 * its id: GitHub lists only the installations the user belongs to.
 */
export async function userCanAccessInstallation(
  userToken: string,
  installationId: number,
): Promise<boolean> {
  return (await userInstallations(userToken)).some((i) => i.id === installationId);
}

/**
 * Where "Attach that installation" sends the browser: GitHub's authorize page for the App, which
 * returns to the Callback URL with a `code` and the state, and no installation id. The callback
 * then picks the one unclaimed installation the user belongs to.
 */
export function authorizeUrl(workspaceId: string): string | null {
  if (!canConnect()) return null;
  return `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(env.GITHUB_APP_CLIENT_ID)}&state=${signedState(workspaceId)}`;
}

/**
 * "Manage repository access": GitHub's configure page for the installation, reached through the
 * start route so the signed state rides in the cookie; after Save ("Redirect on update") the
 * setup callback then knows the workspace. A direct link would bounce to the web root.
 */
export function manageStartUrl(workspaceSlug: string): string | null {
  if (!env.GITHUB_APP_SLUG) return null;
  return `/api/github/manage?workspace=${encodeURIComponent(workspaceSlug)}`;
}

/** The start route for that flow, so the state also travels in the cookie. */
export function attachStartUrl(workspaceSlug: string): string | null {
  if (!canConnect()) return null;
  return `/api/github/attach?workspace=${encodeURIComponent(workspaceSlug)}`;
}

interface RepoResponse {
  full_name: string;
  name: string;
  default_branch?: string;
  private?: boolean;
  pushed_at?: string | null;
}

const toRepo = (r: RepoResponse): GithubRepo => ({
  fullName: r.full_name,
  defaultBranch: r.default_branch ?? "main",
  private: r.private ?? false,
  pushedAt: r.pushed_at ?? null,
});

/** How many repositories the installation covers, for the Get started line. */
export async function countRepositories(token: string): Promise<number> {
  const out = await call<{ total_count?: number }>("/installation/repositories?per_page=1", {
    token,
  });
  return out.total_count ?? 0;
}

/**
 * The wizard's live typeahead. A "selected" installation is a short list, so it is paged and
 * filtered here; an installation on *all* repositories of a large org goes through GitHub's
 * search API, which honours the installation's access, so we never hold the org's inventory.
 */
export async function searchRepositories(
  installation: {
    installationId: number;
    accountLogin: string;
    repositorySelection: string;
    accountType?: string;
  },
  q: string,
  limit = 20,
): Promise<GithubRepoPage> {
  const token = await installationToken(installation.installationId);
  const term = q.trim().toLowerCase();
  if (installation.repositorySelection === "all") {
    const owner = installation.accountType === "User" ? "user" : "org";
    const query = [`${owner}:${installation.accountLogin}`, ...(term ? [term, "in:name"] : [])]
      .map((part) => encodeURIComponent(part))
      .join("+");
    const out = await call<{ total_count?: number; items?: RepoResponse[] }>(
      `/search/repositories?q=${query}&per_page=${limit}`,
      { token },
    );
    const repos = (out.items ?? []).slice(0, limit).map(toRepo);
    return { repos, truncated: (out.total_count ?? repos.length) > repos.length };
  }
  const matched: GithubRepo[] = [];
  let seen = 0;
  let total = 0;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const out = await call<{ total_count?: number; repositories?: RepoResponse[] }>(
      `/installation/repositories?per_page=100&page=${page}`,
      { token },
    );
    const rows = out.repositories ?? [];
    total = out.total_count ?? rows.length;
    seen += rows.length;
    for (const r of rows)
      if (!term || r.name.toLowerCase().includes(term) || r.full_name.toLowerCase().includes(term))
        matched.push(toRepo(r));
    if (rows.length === 0 || seen >= total) break;
  }
  return { repos: matched.slice(0, limit), truncated: matched.length > limit || seen < total };
}

/** `GET /repos/{owner}/{repo}` — used to prove a repository is inside the installation. */
export async function repositoryReachable(token: string, fullName: string): Promise<boolean> {
  try {
    await call<RepoResponse>(`/repos/${fullName}`, { token });
    return true;
  } catch {
    return false;
  }
}

/** The repository's default branch, for a probe that was not told one. */
export async function defaultBranch(token: string, fullName: string): Promise<string> {
  const raw = await call<RepoResponse>(`/repos/${fullName}`, { token });
  return raw.default_branch ?? "main";
}

// --- the dbt probe ---------------------------------------------------------

/** `name:` / `profile:` out of a dbt_project.yml without taking on a YAML dependency. */
function scalar(yaml: string, key: string): string {
  const m = new RegExp(`^\\s*${key}\\s*:\\s*["']?([^"'#\\n]+?)["']?\\s*(?:#.*)?$`, "m").exec(yaml);
  return (m?.[1] ?? "").trim();
}

const asDir = (path: string) => (path ? `/${path.replace(/^\/+|\/+$/g, "")}/` : "/");

/**
 * Looks for `dbt_project.yml` where dbt projects actually live: the subdirectory the wizard was
 * given, then the root, then the two common conventions. First hit wins.
 */
export async function probeDbtProject(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  subdirectory: string,
): Promise<DbtProbe> {
  const given = subdirectory.replace(/^\/+|\/+$/g, "");
  const candidates = [...(given ? [given] : []), "", "dbt", "transform"];
  for (const dir of candidates) {
    const path = dir ? `${dir}/dbt_project.yml` : "dbt_project.yml";
    let content = "";
    try {
      const out = await call<{ content?: string; encoding?: string }>(
        `/repos/${owner}/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`,
        { token },
      );
      if (!out.content) continue;
      content = Buffer.from(out.content, "base64").toString("utf8");
    } catch {
      continue;
    }
    const name = scalar(content, "name");
    const profile = scalar(content, "profile");
    return {
      found: true,
      subdirectory: asDir(dir),
      branch,
      name,
      profile,
      message: `Found dbt_project.yml in ${asDir(dir)} on ${branch}${name ? ` — project ${name}` : ""}${profile ? `, profile ${profile}` : ""}.`,
    };
  }
  return {
    found: false,
    subdirectory: asDir(given),
    branch,
    name: "",
    profile: "",
    message: `No dbt_project.yml found in ${owner}/${repo} on ${branch}.`,
  };
}

// --- check runs --------------------------------------------------------------

export type CheckConclusion =
  | "success"
  | "failure"
  | "neutral"
  | "cancelled"
  | "action_required"
  | "timed_out";

export interface CheckRunPatch {
  status?: "queued" | "in_progress" | "completed";
  conclusion?: CheckConclusion;
  details_url?: string;
  external_id?: string;
  started_at?: string;
  completed_at?: string;
  output?: { title: string; summary: string; text?: string };
}

/** A token that may only write checks on this one repository (the App's only write to GitHub). */
function checksToken(installationId: number, repoFullName: string): Promise<string> {
  const name = repoFullName.split("/")[1] ?? repoFullName;
  return installationToken(installationId, {
    repositories: [name],
    permissions: { checks: "write" },
  });
}

/** Opens a check run on a commit; returns GitHub's id for the later PATCHes. */
export async function createCheckRun(
  installationId: number,
  repoFullName: string,
  input: { name: string; head_sha: string } & CheckRunPatch,
): Promise<number> {
  const out = await call<{ id: number }>(`/repos/${repoFullName}/check-runs`, {
    method: "POST",
    token: await checksToken(installationId, repoFullName),
    body: JSON.stringify(input),
  });
  return out.id;
}

export async function updateCheckRun(
  installationId: number,
  repoFullName: string,
  checkRunId: number,
  patch: CheckRunPatch,
): Promise<void> {
  await call<{ id: number }>(`/repos/${repoFullName}/check-runs/${checkRunId}`, {
    method: "PATCH",
    token: await checksToken(installationId, repoFullName),
    body: JSON.stringify(patch),
  });
}
