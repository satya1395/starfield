# Build context is the repository root:  docker build -f apps/runner/Dockerfile .
# Pinned to bookworm: the unpinned slim tag tracks the newest Debian, whose mirrors sync less reliably.
FROM python:3.12-slim-bookworm
ENV PYTHONUNBUFFERED=1 DBT_SEND_ANONYMOUS_USAGE_STATS=false
# apt over HTTPS: some build hosts (corporate networks, VPNs) block plain HTTP from containers.
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::Retries=5 update \
 && apt-get -o Acquire::Retries=5 install -y --no-install-recommends git \
 && rm -rf /var/lib/apt/lists/*
# One virtualenv per supported dbt line (packages/contracts/dbt-versions.json is the single
# source of truth for the image, the API and the UI). A project pins a line; the executor runs
# /opt/dbt/<line>/bin/dbt. All lines install in the one RUN below, so they share a single layer:
# adding or upgrading one line rebuilds and reinstalls every line, not just that one.
COPY apps/runner/install-dbt-lines.py packages/contracts/dbt-versions.json /tmp/dbt-lines/
RUN python /tmp/dbt-lines/install-dbt-lines.py /tmp/dbt-lines/dbt-versions.json /opt/dbt && rm -rf /tmp/dbt-lines
ENV DBT_LINES_DIR=/opt/dbt
WORKDIR /app
COPY apps/runner/pyproject.toml apps/runner/README.md ./
COPY apps/runner/starfield_runner ./starfield_runner
RUN pip install --no-cache-dir .
# Sample project baked in so a fresh stage can run `local_build` without a Git credential:
# RUNNER_LOCAL_REPOS=acme/analytics=/examples/acme-analytics-dbt
COPY examples /examples
WORKDIR /work
ENV RUNNER_WORKDIR=/work
ENTRYPOINT ["python", "-m", "starfield_runner", "--once"]
