"""OSI fork: team workload and project metrics (read-only).

workload is the data behind the web app's Team workload heat map: everyone in the workspace with the open work
items they are assigned to or lead, plus work finished in the last year. team_metrics and dora_metrics are the
project metrics pages.
"""

from __future__ import annotations

from typing import Any, Literal

from fastmcp import FastMCP

from plane_mcp.client import get_plane_client_context
from plane_mcp.fork_api import ForkApi
from plane_mcp.toolkit import Action, build_annotations, build_description, coerce_list, missing, one_of

NAME = "team"
TITLE = "Team workload and metrics"

TEAM_WINDOWS = ("7", "14", "30", "90")
DORA_WINDOWS = ("7", "30", "90")

ACTIONS = (
    Action(
        "workload",
        optional=("project_ids",),
        note="people with their open work (assigned or led) and work done in the last year; workspace members only",
        read=True,
    ),
    Action(
        "team_metrics",
        ("project_id",),
        ("days", "lead_id"),
        note="per person and lead: delays, reprioritised work, holds and work in parallel",
        read=True,
    ),
    Action(
        "dora_metrics",
        ("project_id",),
        ("days",),
        note="deployment frequency, lead time, change failure rate and time to restore",
        read=True,
    ),
)

FOOTER = (
    f"days is the window: team_metrics {', '.join(TEAM_WINDOWS)}; dora_metrics {', '.join(DORA_WINDOWS)} "
    "(default 30). project_ids narrows workload to some projects; lead_id narrows team_metrics to one lead. "
    "DORA counts work items passing through a state named 'In Deployment'; without one the response says "
    "configured=false."
)

LEGACY: dict[str, str] = {}


def register(mcp: FastMCP) -> None:
    @mcp.tool(
        name=NAME,
        description=build_description("Team workload and project metrics (OSI Plane).", ACTIONS, FOOTER),
        annotations=build_annotations(TITLE, ACTIONS),
    )
    def team(
        action: Literal["workload", "team_metrics", "dora_metrics"],
        project_id: str = "",
        project_ids: list[str] | None = None,
        days: int = 0,
        lead_id: str = "",
    ) -> dict[str, Any] | str:
        client, workspace_slug = get_plane_client_context()
        api = ForkApi(client)

        if action == "workload":
            return api.workload(workspace_slug, coerce_list(project_ids))

        if not project_id:
            return missing(action, "project_id")
        windows = TEAM_WINDOWS if action == "team_metrics" else DORA_WINDOWS
        if days and (error := one_of("days", str(days), windows)):
            return error
        if action == "team_metrics":
            return api.team_metrics(workspace_slug, project_id, days=days, lead_id=lead_id)
        return api.dora_metrics(workspace_slug, project_id, days=days)
