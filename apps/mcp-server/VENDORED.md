# Vendored plane-mcp-server

Copied from `plane-mcp-server` 0.3.4 (PyPI sdist; `CLAUDE.md` and `plane_mcp/tools/README.md` from the upstream
repository at `v0.3.4`), MIT licensed (see `LICENSE`). The first commit that adds this folder is the unchanged copy;
every later commit is an OSI change, so `git log -p -- apps/mcp-server` shows exactly what differs from upstream.

OSI changes cover the fork's additions: lead, reviewer, hold and actual end date on work items, work item types and
custom properties, timesheets, workload and metrics, and project moves. They use the fork's public API (`/api/v1`).

Tests: `docker run --rm -v "$PWD":/src -w /src python:3.12-slim sh -c 'pip install -q -e ".[dev]" && pytest -q'`
