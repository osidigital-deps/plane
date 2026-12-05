# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""A person's week, laid out the way OSI's own timesheet tool takes it (fork feature).

OSI's tool has one row per OSI project and task (PreSales, POC, Meeting, ...), hours per day, and a public
note per day. This builds those rows from the hours logged here and writes each day's note from what the
person did on their work items that day: their comments, state changes and the like. The notes are written
by Claude when an Anthropic API key is set; without one, or if the call fails, each note lists the work
items worked on, so the page is never empty."""

# Python imports
import hashlib
import json
import logging
import os
import re
from collections import defaultdict
from datetime import timedelta
from zoneinfo import ZoneInfo

# Module imports
from plane.db.models import (
    Issue,
    IssueActivity,
    IssueComment,
    IssueWorkLog,
    Project,
    TimesheetProjectSetting,
    User,
)

logger = logging.getLogger("plane.api")

# where presales and other non-client work is booked in OSI's tool
DEFAULT_OSI_PROJECT = "OSI_DE Practice"
DEFAULT_OSI_TASK = "PreSales"
# OSI's tool replaces these with spaces in notes
OSI_FORBIDDEN = re.compile(r"[\\/#~'\"]")
NOTE_LIMIT = 300
MODEL = "claude-opus-5-5"

# an activity's name -> OSI task, first match wins; anything else is presales work
_TASK_RULES = [
    (re.compile(r"\bpoc\b|demo|prototype", re.I), "POC"),
    (re.compile(r"meeting|call|sync|standup|stand-up", re.I), "Meeting"),
    (re.compile(r"recruit|interview|hiring", re.I), "Recruitment"),
    (re.compile(r"soft ?skill", re.I), "Training / Softskills"),
    (re.compile(r"training|learning|course|certif", re.I), "Training / Technical"),
]


def osi_task_for(activity_name):
    """The OSI task hours logged as this activity go to; PreSales when nothing more specific fits."""
    for pattern, task in _TASK_RULES:
        if activity_name and pattern.search(activity_name):
            return task
    return DEFAULT_OSI_TASK


def clean_note(text, limit=NOTE_LIMIT):
    """A note OSI's tool keeps as written: no characters it would blank out, one line, not too long."""
    text = OSI_FORBIDDEN.sub(" ", text or "")
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > limit:
        text = text[: limit - 1].rsplit(" ", 1)[0].rstrip(" ,;.") + "…"
    return text


def fallback_note(items):
    """A plain note for a day: the work items worked on, longest first."""
    ordered = sorted(items, key=lambda item: -item["minutes"])
    return clean_note("; ".join(f"{item['identifier']} {item['name']}".strip() for item in ordered))


def _hours(minutes):
    value = round(minutes / 60, 2)
    return int(value) if value == int(value) else value


def _describe_activity(row):
    """One line about a change a person made to a work item, or None for noise."""
    field, verb = row["field"], row["verb"]
    if field == "state":
        return f"moved to {row['new_value']}"
    if field == "comment" or row["issue_comment_id"]:
        return None  # comments are read in full from issue_comments
    if verb == "created" and not field:
        return "created it"
    if field in ("description", "name"):
        return f"updated the {'title' if field == 'name' else 'description'}"
    if field in ("assignees", "labels", "priority", "start_date", "target_date", "parent", "cycles", "modules"):
        label = {"target_date": "due date", "start_date": "start date", "cycles": "sprint", "modules": "epic"}.get(
            field, field
        )
        return f"changed {label}" + (f" to {row['new_value']}" if row["new_value"] else "")
    if field == "link":
        return "added a link"
    if field == "attachment":
        return "added an attachment"
    return None


def build_week(workspace_id, member_id, monday):
    """The week as OSI rows: [{key, osi_project, osi_task, days: {iso: {minutes, items: [...]}}, minutes}].
    Each item carries what the person did on it that day, for the notes."""
    days = [monday + timedelta(days=i) for i in range(7)]
    logs = list(
        IssueWorkLog.objects.filter(
            workspace_id=workspace_id, member_id=member_id, day__gte=days[0], day__lte=days[-1]
        ).values("issue_id", "project_id", "activity__name", "day", "minutes", "note")
    )
    if not logs:
        return []

    project_ids = {log["project_id"] for log in logs}
    issue_ids = {log["issue_id"] for log in logs}
    settings_by_project = {
        row["project_id"]: row
        for row in TimesheetProjectSetting.objects.filter(project_id__in=project_ids).values(
            "project_id", "osi_project", "osi_task"
        )
    }
    projects = {row["id"]: row for row in Project.objects.filter(id__in=project_ids).values("id", "identifier", "name")}
    issues = {
        row["id"]: row
        for row in Issue.all_objects.filter(id__in=issue_ids).values(
            "id", "sequence_id", "name", "description_stripped", "project_id"
        )
    }

    # what the person did on these items, by item and day in their own timezone
    user = User.objects.filter(id=member_id).values("user_timezone").first() or {}
    try:
        tz = ZoneInfo(user.get("user_timezone") or "UTC")
    except Exception:
        tz = ZoneInfo("UTC")
    window = (days[0] - timedelta(days=1), days[-1] + timedelta(days=2))
    done = defaultdict(list)
    for row in IssueActivity.objects.filter(
        issue_id__in=issue_ids, actor_id=member_id, created_at__date__gte=window[0], created_at__date__lte=window[1]
    ).values("issue_id", "field", "verb", "new_value", "issue_comment_id", "created_at"):
        line = _describe_activity(row)
        if line:
            done[(row["issue_id"], row["created_at"].astimezone(tz).date())].append(line)
    for row in IssueComment.objects.filter(
        issue_id__in=issue_ids, actor_id=member_id, created_at__date__gte=window[0], created_at__date__lte=window[1]
    ).values("issue_id", "comment_stripped", "created_at"):
        if row["comment_stripped"]:
            done[(row["issue_id"], row["created_at"].astimezone(tz).date())].append(
                f"commented: {row['comment_stripped'][:400]}"
            )

    rows = {}
    for log in logs:
        setting = settings_by_project.get(log["project_id"]) or {}
        osi_project = setting.get("osi_project") or DEFAULT_OSI_PROJECT
        osi_task = setting.get("osi_task") or osi_task_for(log["activity__name"])
        key = f"{osi_project} :: {osi_task}"
        row = rows.setdefault(
            key, {"key": key, "osi_project": osi_project, "osi_task": osi_task, "days": {}, "minutes": 0}
        )
        day = row["days"].setdefault(log["day"].isoformat(), {"minutes": 0, "items": []})
        issue = issues.get(log["issue_id"]) or {}
        project = projects.get(log["project_id"]) or {}
        day["minutes"] += log["minutes"]
        row["minutes"] += log["minutes"]
        day["items"].append(
            {
                "identifier": f"{project.get('identifier', '')}-{issue.get('sequence_id', '')}",
                "name": issue.get("name", "Deleted work item"),
                "project": project.get("name", ""),
                "activity": log["activity__name"] or "",
                "minutes": log["minutes"],
                "hours": _hours(log["minutes"]),
                "note": log["note"] or "",
                "about": (issue.get("description_stripped") or "")[:500],
                "done": done.get((log["issue_id"], log["day"]), [])[:12],
            }
        )
    return sorted(rows.values(), key=lambda row: (row["osi_project"], row["osi_task"]))


def fingerprint(rows):
    """Changes when anything the notes are written from changes."""
    return hashlib.sha256(json.dumps(rows, sort_keys=True, default=str).encode()).hexdigest()


def fallback_notes(rows):
    return {f"{row['key']}|{day}": fallback_note(entry["items"]) for row in rows for day, entry in row["days"].items()}


SYSTEM_PROMPT = """You write the daily notes of a consultant's weekly timesheet at OSI Digital.

For every row and day you are given, write one note saying what the person worked on that day under that \
row: concrete outcomes and activities, drawn from the work items, their own notes, comments and changes. \
Lead with the most time-consuming work. Mention work item ids (like DEPRE-198) when helpful. Past tense, \
plain business English, no first person, no filler such as "worked on". At most 250 characters. If the \
only thing known is the work item title, say that it was progressed and name it; never invent detail that \
isn't in the input. Never use these characters: backslash, slash, #, ~, apostrophe or double quote."""


def write_notes(rows):
    """{"<row key>|<day>": note} for every row and day, and the model that wrote them ("" for the plain
    fallback). Falls back per note when the model leaves one out, and entirely when no key is set or the
    call fails."""
    fallback = fallback_notes(rows)
    api_key = os.environ.get("ANTHROPIC_API_KEY")
    if not api_key or not rows:
        return fallback, ""

    import anthropic

    payload = [
        {
            "row": row["key"],
            "days": [
                {"day": day, "hours": _hours(entry["minutes"]), "work_items": entry["items"]}
                for day, entry in sorted(row["days"].items())
            ],
        }
        for row in rows
    ]
    schema = {
        "type": "object",
        "properties": {
            "notes": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"row": {"type": "string"}, "day": {"type": "string"}, "note": {"type": "string"}},
                    "required": ["row", "day", "note"],
                    "additionalProperties": False,
                },
            }
        },
        "required": ["notes"],
        "additionalProperties": False,
    }
    try:
        client = anthropic.Anthropic(api_key=api_key, timeout=90.0)
        response = client.beta.messages.create(
            model=MODEL,
            max_tokens=16000,
            system=SYSTEM_PROMPT,
            messages=[{"role": "user", "content": json.dumps(payload, ensure_ascii=False)}],
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": schema}},
            # a declined request is retried on another Claude model instead of failing
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
        )
        if response.stop_reason in ("refusal", "max_tokens"):
            logger.warning("timesheet summary: model stopped with %s", response.stop_reason)
            return fallback, ""
        text = next((block.text for block in response.content if block.type == "text"), "")
        written = json.loads(text).get("notes", [])
    except anthropic.APIConnectionError:
        logger.warning("timesheet summary: could not reach the Anthropic API")
        return fallback, ""
    except anthropic.APIStatusError as error:
        logger.warning("timesheet summary: Anthropic API error %s", error.status_code)
        return fallback, ""
    except (ValueError, AttributeError):
        logger.warning("timesheet summary: unreadable model output")
        return fallback, ""

    notes = dict(fallback)
    for item in written:
        key = f"{item.get('row')}|{item.get('day')}"
        if key in notes and clean_note(item.get("note")):
            notes[key] = clean_note(item["note"])
    return notes, response.model
