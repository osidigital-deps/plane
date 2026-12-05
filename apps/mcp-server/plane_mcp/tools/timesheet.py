"""OSI fork: timesheets -- hours logged on work items, the weekly timesheet, review and reports.

A person logs time on work items per day (optionally per activity), fills in and submits their week, and the
work item's lead (or a module lead, or a project or workspace admin) approves or sends back each line. Reports
total hours by person, epic, activity, project, week, day and work item. Who may see and do what is decided by
Plane, exactly as in the web app.
"""

from __future__ import annotations

from typing import Any, Literal

from fastmcp import FastMCP

from plane_mcp.client import get_plane_client_context
from plane_mcp.fork_api import ForkApi
from plane_mcp.toolkit import Action, build_annotations, build_description, missing, needs, one_of

NAME = "timesheet"
TITLE = "Timesheets"

ACTIONS = (
    Action(
        "log_time",
        ("project_id", "workitem_id", "day", "minutes"),
        ("activity_id", "note"),
        note="adds to your own entry for that day (and activity)",
    ),
    Action("workitem_time", ("project_id", "workitem_id"), note="time logged on the item and its sub-items", read=True),
    Action(
        "get_week",
        optional=("week", "member_id", "project_id"),
        note="your week by default; member_id reads someone else's if you may review it",
        read=True,
    ),
    Action("set_week", ("entries",), ("week",), note="sets your own hours; minutes=0 clears a cell"),
    Action("submit_week", optional=("week",), note="locks your week and sends it for approval"),
    Action("withdraw_week", optional=("week",), note="takes a submitted week back for editing"),
    Action(
        "review_queue",
        optional=("week", "project_id"),
        note="lines you can approve, everyone's week status (admins) and lines waiting in other weeks",
        read=True,
    ),
    Action("approve", ("week", "member_id"), ("workitem_ids", "note"), note="default: every line waiting for you"),
    Action("reject", ("week", "member_id"), ("workitem_ids", "note"), note="sends the lines back with your note"),
    Action(
        "report",
        ("from_date", "to_date"),
        ("member_id", "project_id"),
        note="hours by person, epic, activity, project, week, day and work item",
        read=True,
    ),
    Action("summary", optional=("week",), note="your week as OSI timesheet rows with their notes", read=True),
    Action("write_summary", ("week",), note="drafts the OSI timesheet notes for your week with Claude"),
    Action("list_activities", ("project_id",), read=True),
    Action("add_activity", ("project_id",), ("name", "preset"), note="project admins; preset='presales' adds the set"),
    Action("update_activity", ("project_id", "activity_id"), ("name", "sort_order", "is_active")),
    Action(
        "remove_activity",
        ("project_id", "activity_id"),
        note="one with hours logged is switched off instead",
        destructive=True,
    ),
    Action("get_osi_mapping", ("project_id",), note="where the project's hours go in OSI's timesheet tool", read=True),
    Action("set_osi_mapping", ("project_id",), ("osi_project", "osi_task"), note="project admins; blank = default"),
)

FOOTER = (
    "Dates are YYYY-MM-DD. week is any day of the week (it is moved to its Monday); without it, the current week. "
    "minutes is a whole number of minutes for one day (90 = 1.5 h).\n"
    "entries for set_week: a list of {issue_id, day, minutes, activity_id?, note?}; issue_id is the work item id. "
    "Projects that use activities need activity_id on every entry -- list_activities gives the ids.\n"
    "A submitted or approved week is locked: log_time and set_week then fail until it is withdrawn or sent back.\n"
    "approve/reject act on one person's week: workitem_ids limits them to those lines."
)

LEGACY: dict[str, str] = {}


def _week(week: str) -> dict[str, Any]:
    return {"week": week} if week else {}


def register(mcp: FastMCP) -> None:
    @mcp.tool(
        name=NAME,
        description=build_description(
            "Timesheets: hours on work items, weekly submit and approve, reports (OSI Plane).", ACTIONS, FOOTER
        ),
        annotations=build_annotations(TITLE, ACTIONS),
    )
    def timesheet(  # noqa: PLR0911, PLR0912 - one branch per action is the point
        action: Literal[
            "log_time",
            "workitem_time",
            "get_week",
            "set_week",
            "submit_week",
            "withdraw_week",
            "review_queue",
            "approve",
            "reject",
            "report",
            "summary",
            "write_summary",
            "list_activities",
            "add_activity",
            "update_activity",
            "remove_activity",
            "get_osi_mapping",
            "set_osi_mapping",
        ],
        project_id: str = "",
        workitem_id: str = "",
        workitem_ids: list[str] | None = None,
        member_id: str = "",
        week: str = "",
        day: str = "",
        minutes: int = 0,
        activity_id: str = "",
        note: str = "",
        entries: list[dict[str, Any]] | None = None,
        from_date: str = "",
        to_date: str = "",
        name: str = "",
        preset: str = "",
        # 0 is a real sort position and False a real state, so these use None for "unchanged".
        sort_order: float | None = None,
        is_active: bool | None = None,
        osi_project: str | None = None,
        osi_task: str | None = None,
    ) -> dict[str, Any] | list[Any] | str | None:
        client, workspace_slug = get_plane_client_context()
        api = ForkApi(client)

        if action == "log_time":
            if error := needs(action, project_id=project_id, workitem_id=workitem_id, day=day, minutes=minutes):
                return error
            body: dict[str, Any] = {"day": day, "minutes": minutes}
            if activity_id:
                body["activity_id"] = activity_id
            if note:
                body["note"] = note
            return api.log_work_item_time(workspace_slug, project_id, workitem_id, body)

        if action == "workitem_time":
            if error := needs(action, project_id=project_id, workitem_id=workitem_id):
                return error
            return api.work_item_time(workspace_slug, project_id, workitem_id)

        if action == "get_week":
            params = _week(week)
            if member_id:
                params["member"] = member_id
            if project_id:
                params["project"] = project_id
            return api.timesheet_week(workspace_slug, params)

        if action == "set_week":
            if not entries:
                return missing(action, "entries")
            return api.set_timesheet_week(workspace_slug, {**_week(week), "entries": entries})

        if action in ("submit_week", "withdraw_week"):
            verb = "submit" if action == "submit_week" else "withdraw"
            return api.submit_timesheet_week(workspace_slug, {**_week(week), "action": verb})

        if action == "review_queue":
            params = _week(week)
            if project_id:
                params["project"] = project_id
            return api.timesheet_review(workspace_slug, params)

        if action in ("approve", "reject"):
            if error := needs(action, week=week, member_id=member_id):
                return error
            body = {"week": week, "member_id": member_id, "action": action}
            if workitem_ids:
                body["issue_ids"] = workitem_ids
            if note:
                body["note"] = note
            return api.review_timesheet(workspace_slug, body)

        if action == "report":
            if error := needs(action, from_date=from_date, to_date=to_date):
                return error
            params = {"from": from_date, "to": to_date}
            if member_id:
                params["member"] = member_id
            if project_id:
                params["project"] = project_id
            return api.timesheet_report(workspace_slug, params)

        if action == "summary":
            return api.timesheet_summary(workspace_slug, _week(week))

        if action == "write_summary":
            if not week:
                return missing(action, "week")
            return api.write_timesheet_summary(workspace_slug, {"week": week})

        # project-scoped settings
        if not project_id:
            return missing(action, "project_id")

        if action == "list_activities":
            return api.timesheet_activities(workspace_slug, project_id)

        if action == "add_activity":
            if error := one_of("preset", preset, ("presales",)):
                return error
            if not name and not preset:
                return missing(action, "name or preset")
            return api.add_timesheet_activity(
                workspace_slug, project_id, {"preset": preset} if preset else {"name": name}
            )

        if action in ("update_activity", "remove_activity"):
            if not activity_id:
                return missing(action, "activity_id")
            if action == "remove_activity":
                return api.remove_timesheet_activity(workspace_slug, project_id, activity_id)
            changes: dict[str, Any] = {}
            if name:
                changes["name"] = name
            if sort_order is not None:
                changes["sort_order"] = sort_order
            if is_active is not None:
                changes["is_active"] = is_active
            if not changes:
                return missing(action, "name, sort_order or is_active")
            return api.update_timesheet_activity(workspace_slug, project_id, activity_id, changes)

        if action == "get_osi_mapping":
            return api.osi_mapping(workspace_slug, project_id)

        # set_osi_mapping
        if osi_project is None and osi_task is None:
            return missing(action, "osi_project or osi_task")
        current = api.osi_mapping(workspace_slug, project_id)
        return api.set_osi_mapping(
            workspace_slug,
            project_id,
            {
                "osi_project": osi_project if osi_project is not None else current.get("osi_project", ""),
                "osi_task": osi_task if osi_task is not None else current.get("osi_task", ""),
            },
        )
