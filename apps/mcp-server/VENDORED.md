# Vendored plane-mcp-server

Copied from `plane-mcp-server` 0.3.4 (PyPI sdist; `CLAUDE.md` and `plane_mcp/tools/README.md` from the upstream
repository at `v0.3.4`), MIT licensed (see `LICENSE`). The first commit that adds this folder is the unchanged copy;
every later commit is an OSI change, so `git log -p -- apps/mcp-server` shows exactly what differs from upstream.

OSI changes cover the fork's additions, through the fork's public API (`/api/v1`, API key):

| Tool | Adds |
| --- | --- |
| `workitem` | `lead`, `reviewer`, `held_for`, `actual_end_date` on create/update; `hold`, `resume`, `move_targets`, `move` |
| `custom_property` (new) | definitions and values: `list`, `get_values`, `set_values`, `create`, `update`, `delete` |
| `timesheet` (new) | log time, weekly timesheet, submit/withdraw, review (approve/reject), reports, OSI summary, activities |
| `team` (new) | `workload`, `team_metrics`, `dora_metrics` (read-only) |
| `workitem_type` | unchanged; its per-project actions now work because the fork serves `work-item-types/` |

Removed: `work_log` (it targets Plane's commercial worklogs API; use `timesheet`). Not exposed: moving a whole
project to another workspace (`plane/utils/project_move.py`), which stays an admin task run from a Django shell.
The workspace-scope and `import_to_project` actions of `workitem_type` still need Plane's commercial edition.

Tests: `docker run --rm -v "$PWD":/src -w /src python:3.12-slim sh -c 'pip install -q -e ".[dev]" && pytest -q'`
