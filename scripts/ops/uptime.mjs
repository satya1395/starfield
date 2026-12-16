#!/usr/bin/env node
// Check that the public surfaces answer. Runs in GitHub Actions, which needs nothing from AWS, so
// it keeps working when the AWS account does not. That is the point: an account-level outage (a
// suspension, a billing hold) takes every AWS-side alarm down with it.
//
// The addresses come from UPTIME_URLS (the repository variable of the same name in the workflow),
// separated by spaces, commas or new lines: each stage's console and its `/api/health`. Every one
// is required, so an API that stops answering opens the issue as surely as the console.
//
//   UPTIME_URLS="https://dev.example.com/ https://dev.example.com/api/health" \
//     node scripts/ops/uptime.mjs          -> exits 1 if any target is down, 2 if none is set
//   node scripts/ops/uptime.mjs --json     -> machine-readable, same exit code

const TARGETS = (process.env.UPTIME_URLS ?? "")
  .split(/[\s,]+/)
  .filter(Boolean)
  .map((url) => ({ name: new URL(url).host + new URL(url).pathname, url, required: true }));
if (!TARGETS.length) {
  console.log(
    "UPTIME_URLS is empty: nothing to check. Set it to each stage's console and /api/health.",
  );
  process.exit(2);
}

const TIMEOUT_MS = 20_000;
const ATTEMPTS = 3; // a single failure is usually the network, not the site

async function once(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await fetch(url, { signal: controller.signal, redirect: "follow" });
    return {
      ok: res.status >= 200 && res.status < 400,
      status: res.status,
      ms: Date.now() - started,
    };
  } catch (err) {
    return { ok: false, status: 0, ms: Date.now() - started, error: String(err.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

async function check(target) {
  let last;
  for (let i = 0; i < ATTEMPTS; i++) {
    last = await once(target.url);
    if (last.ok) break;
    if (i < ATTEMPTS - 1) await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
  }
  return { ...target, ...last };
}

const results = await Promise.all(TARGETS.map(check));
const broken = results.filter((r) => !r.ok && r.required);
const degraded = results.filter((r) => !r.ok && !r.required);

if (process.argv.includes("--json")) {
  console.log(
    JSON.stringify({ broken: broken.length, degraded: degraded.length, results }, null, 2),
  );
} else {
  for (const r of results) {
    const mark = r.ok ? "ok  " : r.required ? "DOWN" : "warn";
    console.log(
      `${mark} ${String(r.status).padStart(3)} ${String(r.ms).padStart(5)}ms  ${r.name}  ${r.url}${r.error ? `  (${r.error})` : ""}`,
    );
  }
  if (broken.length)
    console.log(
      `\n${broken.length} required target(s) down: ${broken.map((b) => b.name).join(", ")}`,
    );
  else if (degraded.length)
    console.log(
      `\nsite up; ${degraded.length} non-required target(s) down: ${degraded.map((d) => d.name).join(", ")}`,
    );
  else console.log("\neverything up");
}

process.exit(broken.length ? 1 : 0);
