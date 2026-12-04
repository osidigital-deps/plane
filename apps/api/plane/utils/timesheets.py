# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Timesheet helpers: weeks across a workspace, who reviews what, epics (top-level parents) and the hours
report (fork feature)."""

from collections import defaultdict
from datetime import date, timedelta

from django.utils import timezone

from plane.db.models import (
    Issue,
    IssueWorkLog,
    ModuleIssue,
    ProjectMember,
    TimesheetItemApproval,
    TimesheetWeek,
    WorkspaceMember,
)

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


def is_workspace_admin(user, workspace_id):
    return WorkspaceMember.objects.filter(
        workspace_id=workspace_id, member=user, is_active=True, role__gte=ADMIN_ROLE
    ).exists()


def project_ids_with_role(user, workspace_id, role):
    """Projects of the workspace where the person is an active member with at least that role."""
    return set(
        ProjectMember.objects.filter(
            workspace_id=workspace_id,
            member=user,
            is_active=True,
            role__gte=role,
            project__archived_at__isnull=True,
        ).values_list("project_id", flat=True)
    )


def item_leads(issue_ids):
    """Work item id -> the people who may approve hours on it: its lead and the leads of its modules
    (active members of the work item's project only). Remove the person who logged the hours before use."""
    issue_ids = set(issue_ids)
    project_of = dict(Issue.all_objects.filter(pk__in=issue_ids).values_list("id", "project_id"))
    active = defaultdict(set)
    for project_id, member_id in ProjectMember.objects.filter(
        project_id__in=set(project_of.values()), is_active=True, role__gte=MEMBER_ROLE
    ).values_list("project_id", "member_id"):
        active[project_id].add(member_id)
    leads = defaultdict(set)
    for issue_id, lead_id in Issue.all_objects.filter(pk__in=issue_ids, lead_id__isnull=False).values_list(
        "id", "lead_id"
    ):
        leads[issue_id].add(lead_id)
    for issue_id, lead_id in ModuleIssue.objects.filter(
        issue_id__in=issue_ids, module__deleted_at__isnull=True, module__lead_id__isnull=False
    ).values_list("issue_id", "module__lead_id"):
        leads[issue_id].add(lead_id)
    return {
        issue_id: {user for user in leads.get(issue_id, set()) if user in active.get(project_of.get(issue_id), set())}
        for issue_id in issue_ids
    }


def approvers_of(leads, issue_id, submitter_id):
    """Who can approve this person's hours on this item; empty means it falls to the project admins."""
    return leads.get(issue_id, set()) - {submitter_id}


class Reviewer:
    """What one person may review in a workspace: everything as a workspace admin, every item of a project
    they administer, and items they (or a module of the item) lead."""

    def __init__(self, user, workspace_id):
        self.user_id = user.id
        self.is_workspace_admin = is_workspace_admin(user, workspace_id)
        self.admin_projects = project_ids_with_role(user, workspace_id, ADMIN_ROLE)

    def can_review(self, leads, issue_id, project_id, submitter_id):
        return (
            self.is_workspace_admin
            or project_id in self.admin_projects
            or self.user_id in approvers_of(leads, issue_id, submitter_id)
        )


def week_logs(week):
    return IssueWorkLog.objects.filter(
        workspace_id=week.workspace_id,
        member_id=week.member_id,
        day__gte=week.week_start,
        day__lte=week.week_start + timedelta(days=6),
    )


def week_item_minutes(week):
    """Work item id -> minutes the person logged on it in that week (all activities)."""
    totals = defaultdict(int)
    for issue_id, minutes in week_logs(week).values_list("issue_id", "minutes"):
        totals[issue_id] += minutes
    return dict(totals)


def submit_week_items(week, approved_projects=frozenset(), approve_all=False):
    """Put each work item of a week up for approval. Items already approved with the same hours stay
    approved; items in `approved_projects` (projects the person administers) or everything when
    `approve_all` (a workspace admin) are approved straight away."""
    minutes = week_item_minutes(week)
    project_of = dict(Issue.all_objects.filter(pk__in=minutes.keys()).values_list("id", "project_id"))
    existing = {row.issue_id: row for row in TimesheetItemApproval.objects.filter(week=week)}
    now = timezone.now()
    for issue_id, row in existing.items():
        if issue_id not in minutes:
            TimesheetItemApproval.all_objects.filter(pk=row.pk).delete()
    for issue_id, total in minutes.items():
        auto = approve_all or project_of.get(issue_id) in approved_projects
        row = existing.get(issue_id)
        if row is None:
            row = TimesheetItemApproval(project_id=project_of[issue_id], week=week, issue_id=issue_id)
        elif not auto and row.status == TimesheetItemApproval.Status.APPROVED and row.minutes == total:
            continue
        row.minutes = total
        row.note = ""
        if auto:
            row.status, row.reviewed_by_id, row.reviewed_at = (
                TimesheetItemApproval.Status.APPROVED,
                week.member_id,
                now,
            )
        else:
            row.status, row.reviewed_by, row.reviewed_at = TimesheetItemApproval.Status.SUBMITTED, None, None
        row.save()
    refresh_week_status(week)


def refresh_week_status(week):
    """A week is approved once every item is, sent back while any item is, otherwise waiting."""
    rows = list(TimesheetItemApproval.objects.filter(week=week).select_related("issue__project"))
    if not rows:
        return week
    statuses = {row.status for row in rows}
    if statuses == {TimesheetItemApproval.Status.APPROVED}:
        last = max(rows, key=lambda row: row.reviewed_at or timezone.now())
        week.status = TimesheetWeek.Status.APPROVED
        week.reviewed_by_id, week.reviewed_at, week.review_note = last.reviewed_by_id, last.reviewed_at, ""
    elif TimesheetItemApproval.Status.REJECTED in statuses:
        sent_back = [row for row in rows if row.status == TimesheetItemApproval.Status.REJECTED]
        last = max(sent_back, key=lambda row: row.reviewed_at or timezone.now())
        week.status = TimesheetWeek.Status.REJECTED
        week.reviewed_by_id, week.reviewed_at = last.reviewed_by_id, last.reviewed_at
        week.review_note = "\n".join(
            f"{row.issue.project.identifier}-{row.issue.sequence_id}: {row.note}" for row in sent_back
        )[:2000]
    else:
        week.status = TimesheetWeek.Status.SUBMITTED
        week.reviewed_by_id, week.reviewed_at, week.review_note = None, None, ""
    week.save()
    return week


def issue_index(project_ids):
    """Every work item of the projects (archived included, so old logs still resolve): id -> row."""
    rows = Issue.all_objects.filter(project_id__in=list(project_ids), deleted_at__isnull=True).values(
        "id",
        "name",
        "sequence_id",
        "parent_id",
        "project_id",
        "state__group",
        "project__identifier",
        "archived_at",
        "is_draft",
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
    return {
        "id": str(issue_id),
        "identifier": identifier(row),
        "name": row["name"],
        "project_id": str(row["project_id"]),
    }


def build_report(workspace_id, project_ids, start, end, member_id=None):
    """Hours logged in the projects between two days (inclusive), sliced every way the charts need."""
    project_ids = list(project_ids)
    logs = IssueWorkLog.objects.filter(
        workspace_id=workspace_id, project_id__in=project_ids, day__gte=start, day__lte=end
    )
    if member_id:
        logs = logs.filter(member_id=member_id)
    logs = list(logs.values("issue_id", "project_id", "member_id", "day", "minutes", "activity__name"))
    index = issue_index(project_ids)
    parents = parents_in(index)

    weeks = []
    cursor = week_start(start)
    while cursor <= end:
        weeks.append(cursor)
        cursor += timedelta(days=7)

    statuses = TimesheetWeek.objects.filter(workspace_id=workspace_id, week_start__in=weeks)
    if member_id:
        statuses = statuses.filter(member_id=member_id)
    status_of = {(row.member_id, row.week_start): row.status for row in statuses}
    item_status = {
        (row.week.member_id, row.week.week_start, row.issue_id): row.status
        for row in TimesheetItemApproval.objects.filter(week__in=statuses).select_related("week")
    }

    by_member = defaultdict(lambda: {"minutes": 0, "approved": 0, "submitted": 0, "draft": 0})
    by_epic = defaultdict(lambda: {"minutes": 0, "members": set(), "items": set()})
    by_issue = defaultdict(lambda: {"minutes": 0, "members": set()})
    by_activity = defaultdict(lambda: {"minutes": 0, "members": set()})
    by_project = defaultdict(int)
    by_week = {w: {"minutes": 0, "by_member": defaultdict(int)} for w in weeks}
    by_day = defaultdict(int)
    epic_cache = {}

    for log in logs:
        minutes = log["minutes"]
        member = log["member_id"]
        week = week_start(log["day"])
        state = item_status.get(
            (member, week, log["issue_id"]), status_of.get((member, week), TimesheetWeek.Status.DRAFT)
        )
        if status_of.get((member, week)) == TimesheetWeek.Status.DRAFT and state != "approved":
            state = TimesheetWeek.Status.DRAFT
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

        activity = log["activity__name"]
        by_activity[activity]["minutes"] += minutes
        by_activity[activity]["members"].add(member)
        by_project[log["project_id"]] += minutes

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
        "by_activity": sorted(
            (
                {"activity": name, "hours": hours(row["minutes"]), "people": len(row["members"])}
                for name, row in by_activity.items()
            ),
            key=lambda row: (row["activity"] is None, -row["hours"]),
        ),
        "by_project": sorted(
            ({"project_id": str(project), "hours": hours(minutes)} for project, minutes in by_project.items()),
            key=lambda row: -row["hours"],
        ),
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
