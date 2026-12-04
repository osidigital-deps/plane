# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Timesheet helpers: weeks, epics (top-level parents) and the hours report (fork feature)."""

from collections import defaultdict
from datetime import date, timedelta

from plane.db.models import Issue, IssueWorkLog, ProjectMember, TimesheetWeek

ADMIN_ROLE = 20
MEMBER_ROLE = 15


def week_start(day):
    """Monday of the week the day falls in."""
    return day - timedelta(days=day.weekday())


def parse_day(value, default=None):
    """'YYYY-MM-DD' -> date, or the default when missing or malformed."""
    if not value:
        return default
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return default


def hours(minutes):
    return round((minutes or 0) / 60, 2)


def project_role(user, project_id):
    member = ProjectMember.objects.filter(project_id=project_id, member=user, is_active=True).first()
    return member.role if member else 0


def issue_index(project_id):
    """Every work item of the project (archived included, so old logs still resolve): id -> row."""
    rows = Issue.all_objects.filter(project_id=project_id, deleted_at__isnull=True).values(
        "id", "name", "sequence_id", "parent_id", "state__group", "project__identifier", "archived_at", "is_draft"
    )
    index = {}
    for row in rows:
        # only live work items can be picked for new time
        row["is_open_item"] = row.pop("archived_at") is None and not row.pop("is_draft")
        index[row["id"]] = row
    return index


def parents_in(index):
    """Ids of the work items that have sub-items."""
    return {row["parent_id"] for row in index.values() if row["parent_id"]}


def epic_of(issue_id, index, parents=None):
    """Top-level parent of a work item within the project, or None when it is not part of a tree."""
    current = index.get(issue_id)
    if current is None:
        return None
    seen = {issue_id}
    root = issue_id
    while current and current["parent_id"] and current["parent_id"] in index and current["parent_id"] not in seen:
        root = current["parent_id"]
        seen.add(root)
        current = index[root]
    if root != issue_id:
        return root
    # a parent with sub-items is its own epic
    parents = parents if parents is not None else parents_in(index)
    return issue_id if issue_id in parents else None


def identifier(row):
    return f"{row['project__identifier']}-{row['sequence_id']}" if row else ""


def issue_summary(issue_id, index):
    row = index.get(issue_id)
    if row is None:
        return None
    return {"id": str(issue_id), "identifier": identifier(row), "name": row["name"]}


def build_report(project_id, start, end, member_id=None):
    """Hours logged in the project between two days (inclusive), sliced every way the charts need."""
    logs = IssueWorkLog.objects.filter(project_id=project_id, day__gte=start, day__lte=end)
    if member_id:
        logs = logs.filter(member_id=member_id)
    logs = list(logs.values("issue_id", "member_id", "day", "minutes"))
    index = issue_index(project_id)
    parents = parents_in(index)

    weeks = []
    cursor = week_start(start)
    while cursor <= end:
        weeks.append(cursor)
        cursor += timedelta(days=7)

    statuses = TimesheetWeek.objects.filter(project_id=project_id, week_start__in=weeks)
    if member_id:
        statuses = statuses.filter(member_id=member_id)
    status_of = {(row.member_id, row.week_start): row.status for row in statuses}

    by_member = defaultdict(lambda: {"minutes": 0, "approved": 0, "submitted": 0, "draft": 0})
    by_epic = defaultdict(lambda: {"minutes": 0, "members": set(), "items": set()})
    by_issue = defaultdict(lambda: {"minutes": 0, "members": set()})
    by_week = {w: {"minutes": 0, "by_member": defaultdict(int)} for w in weeks}
    by_day = defaultdict(int)
    epic_cache = {}

    for log in logs:
        minutes = log["minutes"]
        member = log["member_id"]
        week = week_start(log["day"])
        state = status_of.get((member, week), TimesheetWeek.Status.DRAFT)
        bucket = by_member[member]
        bucket["minutes"] += minutes
        if state == TimesheetWeek.Status.APPROVED:
            bucket["approved"] += minutes
        elif state == TimesheetWeek.Status.SUBMITTED:
            bucket["submitted"] += minutes
        else:
            bucket["draft"] += minutes

        if log["issue_id"] not in epic_cache:
            epic_cache[log["issue_id"]] = epic_of(log["issue_id"], index, parents)
        epic = epic_cache[log["issue_id"]]
        by_epic[epic]["minutes"] += minutes
        by_epic[epic]["members"].add(member)
        by_epic[epic]["items"].add(log["issue_id"])

        by_issue[log["issue_id"]]["minutes"] += minutes
        by_issue[log["issue_id"]]["members"].add(member)
        if week in by_week:
            by_week[week]["minutes"] += minutes
            by_week[week]["by_member"][member] += minutes
        by_day[log["day"]] += minutes

    total = sum(log["minutes"] for log in logs)
    approved = sum(row["approved"] for row in by_member.values())
    submitted = sum(row["submitted"] for row in by_member.values())

    epics = []
    for epic, row in by_epic.items():
        epics.append(
            {
                "epic": issue_summary(epic, index) if epic else None,
                "hours": hours(row["minutes"]),
                "people": len(row["members"]),
                "work_items": len(row["items"]),
            }
        )
    epics.sort(key=lambda row: (row["epic"] is None, -row["hours"]))

    items = []
    for issue_id, row in by_issue.items():
        summary = issue_summary(issue_id, index) or {"id": str(issue_id), "identifier": "", "name": "Deleted"}
        epic = epic_cache.get(issue_id)
        items.append(
            {
                **summary,
                "epic_id": str(epic) if epic else None,
                "state_group": (index.get(issue_id) or {}).get("state__group"),
                "hours": hours(row["minutes"]),
                "people": len(row["members"]),
            }
        )
    items.sort(key=lambda row: -row["hours"])

    return {
        "from": start.isoformat(),
        "to": end.isoformat(),
        "totals": {
            "hours": hours(total),
            "approved_hours": hours(approved),
            "submitted_hours": hours(submitted),
            "draft_hours": hours(total - approved - submitted),
            "people": len(by_member),
            "work_items": len(by_issue),
            "epics": len([e for e in by_epic if e]),
        },
        "by_member": sorted(
            (
                {
                    "member_id": str(member),
                    "hours": hours(row["minutes"]),
                    "approved_hours": hours(row["approved"]),
                    "submitted_hours": hours(row["submitted"]),
                    "draft_hours": hours(row["draft"]),
                }
                for member, row in by_member.items()
            ),
            key=lambda row: -row["hours"],
        ),
        "by_epic": epics,
        "by_week": [
            {
                "week_start": week.isoformat(),
                "hours": hours(row["minutes"]),
                "by_member": {str(member): hours(minutes) for member, minutes in row["by_member"].items()},
            }
            for week, row in by_week.items()
        ],
        "by_day": [
            {
                "day": (start + timedelta(days=offset)).isoformat(),
                "hours": hours(by_day[start + timedelta(days=offset)]),
            }
            for offset in range((end - start).days + 1)
        ],
        "by_work_item": items[:50],
    }
