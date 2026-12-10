# Security policy

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private vulnerability reporting on this
repository (Security → Report a vulnerability). Include what you found, how to reproduce it, and
what an attacker could do with it.

You will get an acknowledgement within a week. Fixes land on `main`; there are no maintained
release branches yet, so the fix is the latest commit.

## What is in scope

Anything that lets one workspace read or change another workspace's data, credentials or runs;
anything that exposes a stored secret to a browser, a log or a runner that should not hold it;
and authentication or authorization bypasses in the API or the runner protocol.

How the boundary is designed, and what is known to be open, is in
[docs/SECURITY.md](docs/SECURITY.md).
