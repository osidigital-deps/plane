# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Timesheets (fork feature).

A person fills one week per workspace with their hours on work items from every project they belong to,
each tagged with one of the project's activities when it has any. On submit, each work item's hours go to
that item's lead or a lead of one of its modules; any of them can approve or send back. Project admins can
act on every item of their project (their own hours in it are approved on submit), workspace admins on
everything (their own weeks are approved on submit). Reports cover the projects you may see.
"""

# Python imports
import os
import uuid
from collections import defaultdict
from datetime import timedelta

# Django imports
from django.db import transaction
from django.db.models import Max, Sum
from django.utils import timezone

# Third party imports
from rest_framework import status
from rest_framework.response import Response

# Module imports
from . import BaseAPIView
from plane.app.permissions import ROLE, ProjectEntityPermission, allow_permission
from plane.db.models import (
    Issue,
    IssueActivity,
    IssueAssignee,
    IssueWorkLog,
    TimesheetActivity,
    TimesheetItemApproval,
    TimesheetProjectSetting,
    TimesheetWeek,
    TimesheetWeekSummary,
    Workspace,
    WorkspaceMember,
)
from plane.db.models.timesheet import MINUTES_PER_DAY, PRESALES_ACTIVITIES
from plane.utils.timesheet_summary import (
    DEFAULT_OSI_PROJECT,
    build_week,
    fallback_notes,
    fingerprint,
    write_notes,
)
from plane.utils.timesheets import (
    ADMIN_ROLE,
    MEMBER_ROLE,
    Reviewer,
    approvers_of,
    build_report,
    epic_of,
    hours,
    is_workspace_admin,
    issue_index,
    issue_summary,
    item_leads,
    parents_in,
    parse_day,
    project_ids_with_role,
    refresh_week_status,
    submit_week_items,
    week_item_minutes,
    week_start,
)

CLOSED_GROUPS = ("completed", "cancelled")


def _uuid(value):
    try:
        return uuid.UUID(str(value))
    except (TypeError, ValueError):
        return None


def _week_record(workspace_id, member_id, monday):
    return TimesheetWeek.objects.filter(workspace_id=workspace_id, member_id=member_id, week_start=monday).first()


def _week_payload(record):
    if record is None:
        return {
            "status": TimesheetWeek.Status.DRAFT,
            "submitted_at": None,
            "reviewed_by": None,
            "reviewed_at": None,
            "review_note": "",
        }
    return {
        "status": record.status,
        "submitted_at": record.submitted_at,
        "reviewed_by": str(record.reviewed_by_id) if record.reviewed_by_id else None,
        "reviewed_at": record.reviewed_at,
        "review_note": record.review_note,
    }


def _approval_payload(approval):
    return {
        "status": approval.status,
        "approved_minutes": approval.minutes if approval.status == TimesheetItemApproval.Status.APPROVED else None,
        "reviewed_by": str(approval.reviewed_by_id) if approval.reviewed_by_id else None,
        "reviewed_at": approval.reviewed_at,
        "note": approval.note,
    }


def _locked_error():
    return Response(
        {"error": "This week has been submitted. Withdraw it (or ask an approver to send it back) to change it."},
        status=status.HTTP_409_CONFLICT,
    )


def active_activities(project_ids):
    """project id -> its activities people can pick, in order."""
    result = defaultdict(list)
    for row in TimesheetActivity.objects.filter(project_id__in=list(project_ids), is_active=True).values(
        "id", "project_id", "name"
    ):
        result[row["project_id"]].append({"id": str(row["id"]), "name": row["name"]})
    return result


def save_minutes(issue, member, day, minutes, activity=None, note=None):
    """Set (not add) a person's minutes on a work item for a day and activity; 0 removes the entry."""
    existing = IssueWorkLog.objects.filter(issue=issue, member=member, day=day, activity=activity).first()
    if minutes <= 0:
        if existing:
            IssueWorkLog.all_objects.filter(pk=existing.pk).delete()
        return None
    if existing:
        existing.minutes = minutes
        if note is not None:
            existing.note = note
        existing.save(update_fields=["minutes", "note", "updated_at"])
        return existing
    return IssueWorkLog.objects.create(
        project_id=issue.project_id,
        issue=issue,
        member=member,
        activity=activity,
        day=day,
        minutes=minutes,
        note=note or "",
    )


def _day_total(member, day):
    return IssueWorkLog.objects.filter(member=member, day=day).aggregate(total=Sum("minutes"))["total"] or 0


def _resolve_activity(issue, activity_id, activities):
    """The activity for hours on this work item: required when its project has activities."""
    choices = activities.get(issue.project_id, [])
    if not choices:
        return None, None
    if not activity_id:
        return None, "Pick an activity for these hours"
    activity = TimesheetActivity.objects.filter(pk=activity_id, project_id=issue.project_id, is_active=True).first()
    if activity is None:
        return None, "That activity isn't available on this work item's project"
    return activity, None


class TimesheetWeekEndpoint(BaseAPIView):
    """
    GET  ?week=YYYY-MM-DD[&member=<id>][&project=<id>]  -> a person's week: a row per work item and activity
    PUT  {week, entries: [{issue_id, activity_id?, day, minutes, note?}]}  -> set your own hours (0 clears)
    """

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER], level="WORKSPACE")
    def get(self, request, slug):
        workspace = Workspace.objects.get(slug=slug)
        monday = week_start(parse_day(request.query_params.get("week"), timezone.localdate()))
        member_id = request.query_params.get("member") or str(request.user.id)
        if member_id != str(request.user.id) and not is_workspace_admin(request.user, workspace.id):
            return Response({"error": "Only workspace admins can see other people's timesheets"}, status=403)
        return self._week(request, workspace, monday, member_id, _uuid(request.query_params.get("project")))

    @staticmethod
    def _in_play(issue_ids, member_id, days):
        """Of these work items, the ones in play in the week: in progress, finished in the week, planned
        across it, or changed by the person during it."""
        if not issue_ids:
            return set()
        first, last = days[0], days[-1]
        in_play = set()
        for row in Issue.issue_objects.filter(pk__in=issue_ids).values(
            "id", "state__group", "completed_at", "start_date", "target_date"
        ):
            group = row["state__group"]
            if group == "started":
                in_play.add(row["id"])
            elif group == "completed":
                if row["completed_at"] and first <= row["completed_at"].date() <= last:
                    in_play.add(row["id"])
            elif group != "cancelled":
                start = row["start_date"] or row["target_date"]
                end = row["target_date"] or row["start_date"]
                if start and end and start <= last and end >= first:
                    in_play.add(row["id"])
        in_play |= set(
            IssueActivity.objects.filter(
                issue_id__in=issue_ids,
                actor_id=member_id,
                created_at__date__gte=first,
                created_at__date__lte=last + timedelta(days=1),
            ).values_list("issue_id", flat=True)
        )
        return in_play

    def _week(self, request, workspace, monday, member_id, only_project=None):
        member_uuid = _uuid(member_id)
        days = [monday + timedelta(days=i) for i in range(7)]
        my_projects = project_ids_with_role(member_uuid, workspace.id, MEMBER_ROLE) if member_uuid else set()
        logs = IssueWorkLog.objects.filter(
            workspace_id=workspace.id, member_id=member_uuid, day__gte=days[0], day__lte=days[-1]
        )
        if only_project:
            logs = logs.filter(project_id=only_project)
        logs = list(logs.values("issue_id", "project_id", "activity_id", "activity__name", "day", "minutes", "note"))
        index = issue_index(my_projects | {log["project_id"] for log in logs})
        parents = parents_in(index)

        rows = {}
        for log in logs:
            key = (log["issue_id"], log["activity_id"])
            row = rows.get(key)
            if row is None:
                epic = epic_of(log["issue_id"], index, parents)
                row = rows[key] = {
                    **(
                        issue_summary(log["issue_id"], index)
                        or {
                            "id": str(log["issue_id"]),
                            "identifier": "",
                            "name": "Deleted",
                            "project_id": str(log["project_id"]),
                        }
                    ),
                    "activity_id": str(log["activity_id"]) if log["activity_id"] else None,
                    "activity_name": log["activity__name"],
                    "epic": issue_summary(epic, index) if epic and epic != log["issue_id"] else None,
                    "state_group": (index.get(log["issue_id"]) or {}).get("state__group"),
                    "entries": {},
                    "minutes": 0,
                }
            row["entries"][log["day"].isoformat()] = {"minutes": log["minutes"], "note": log["note"]}
            row["minutes"] += log["minutes"]

        record = _week_record(workspace.id, member_uuid, monday)
        approvals = (
            {a.issue_id: a for a in TimesheetItemApproval.objects.filter(week=record)} if record is not None else {}
        )
        leads = item_leads({issue_id for issue_id, _ in rows})
        for (issue_id, _), row in rows.items():
            approval = approvals.get(issue_id)
            row["approval"] = _approval_payload(approval) if approval else None
            row["approvers"] = sorted(str(user) for user in approvers_of(leads, issue_id, member_uuid))

        # work items to pick from. The person's own (assignee or lead), Done ones included, come first; those in
        # play this week are flagged and are all the picker shows until something is typed. Other open work
        # items of their projects follow, for search only.
        pick_from = {only_project} & my_projects if only_project else my_projects
        mine = set(
            IssueAssignee.objects.filter(project_id__in=pick_from, assignee_id=member_uuid).values_list(
                "issue_id", flat=True
            )
        ) | set(Issue.issue_objects.filter(project_id__in=pick_from, lead_id=member_uuid).values_list("id", flat=True))
        this_week = self._in_play(mine, member_uuid, days)
        # work items the person moved from one state to another during the week: the grid starts with these
        moved = set(
            IssueActivity.objects.filter(
                project_id__in=pick_from,
                actor_id=member_uuid,
                field="state",
                created_at__date__gte=days[0],
                created_at__date__lte=days[-1],
            ).values_list("issue_id", flat=True)
        )
        candidates = []
        for issue_id, row in index.items():
            if row["project_id"] not in pick_from or not row["is_open_item"]:
                continue
            group = row["state__group"]
            is_mine = issue_id in mine
            if group == "cancelled" or (group == "completed" and not is_mine and issue_id not in moved):
                continue
            epic = epic_of(issue_id, index, parents)
            candidates.append(
                {
                    **issue_summary(issue_id, index),
                    "epic": issue_summary(epic, index) if epic and epic != issue_id else None,
                    "mine": is_mine,
                    "this_week": issue_id in this_week or issue_id in moved,
                    "moved": issue_id in moved,
                    "state_group": group,
                }
            )
        candidates.sort(
            key=lambda row: (
                not row["mine"],
                not row["this_week"],
                row["state_group"] == "completed",
                row["identifier"],
            )
        )

        by_day = defaultdict(int)
        for row in rows.values():
            for day, entry in row["entries"].items():
                by_day[day] += entry["minutes"]

        return Response(
            {
                "week_start": monday.isoformat(),
                "days": [d.isoformat() for d in days],
                "member_id": str(member_id),
                **_week_payload(record),
                "rows": sorted(rows.values(), key=lambda row: (row["identifier"], row["activity_name"] or "")),
                "candidates": candidates[:1000],
                "activities": {str(project): items for project, items in active_activities(pick_from).items()},
                "day_totals": {d.isoformat(): by_day[d.isoformat()] for d in days},
                "total_minutes": sum(by_day.values()),
                "can_review": Reviewer(request.user, workspace.id).is_workspace_admin
                or bool(project_ids_with_role(request.user, workspace.id, ADMIN_ROLE)),
            },
            status=status.HTTP_200_OK,
        )

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER], level="WORKSPACE")
    def put(self, request, slug):
        workspace = Workspace.objects.get(slug=slug)
        monday = week_start(parse_day(request.data.get("week"), timezone.localdate()))
        record = _week_record(workspace.id, request.user.id, monday)
        if record and record.is_locked:
            return _locked_error()
        entries = request.data.get("entries") or []
        if not isinstance(entries, list) or not entries:
            return Response({"error": "entries is required"}, status=status.HTTP_400_BAD_REQUEST)

        my_projects = project_ids_with_role(request.user, workspace.id, MEMBER_ROLE)
        issue_ids = {_uuid(entry.get("issue_id")) for entry in entries}
        issues = {i.id: i for i in Issue.issue_objects.filter(project_id__in=my_projects, pk__in=issue_ids)}
        activities = active_activities({issue.project_id for issue in issues.values()})
        cleaned = []
        for entry in entries:
            issue = issues.get(_uuid(entry.get("issue_id")))
            day = parse_day(entry.get("day"))
            try:
                minutes = int(round(float(entry.get("minutes") or 0)))
            except (TypeError, ValueError):
                minutes = -1
            if issue is None:
                return Response({"error": "Unknown work item"}, status=status.HTTP_400_BAD_REQUEST)
            if day is None or week_start(day) != monday:
                return Response({"error": "Each day must fall in the week"}, status=status.HTTP_400_BAD_REQUEST)
            if minutes < 0 or minutes > MINUTES_PER_DAY:
                return Response({"error": "Hours must be between 0 and 24"}, status=status.HTTP_400_BAD_REQUEST)
            activity_id = entry.get("activity_id")
            if minutes == 0 and activity_id:
                # clearing a cell: the activity only has to exist on the row
                activity = TimesheetActivity.all_objects.filter(pk=activity_id, project_id=issue.project_id).first()
            else:
                activity, error = _resolve_activity(issue, activity_id, activities)
                if error:
                    return Response({"error": error}, status=status.HTTP_400_BAD_REQUEST)
            note = entry.get("note")
            cleaned.append((issue, day, minutes, activity, note if isinstance(note, str) else None))

        with transaction.atomic():
            for issue, day, minutes, activity, note in cleaned:
                save_minutes(issue, request.user, day, minutes, activity, note)
            for day in {day for _, day, _, _, _ in cleaned}:
                if _day_total(request.user, day) > MINUTES_PER_DAY:
                    transaction.set_rollback(True)
                    return Response(
                        {"error": f"More than 24 hours logged on {day.isoformat()}"},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
        return self._week(request, workspace, monday, str(request.user.id), _uuid(request.data.get("project")))


class TimesheetSubmitEndpoint(BaseAPIView):
    """POST {week, action: "submit" | "withdraw"} for your own week in the workspace."""

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER], level="WORKSPACE")
    def post(self, request, slug):
        workspace = Workspace.objects.get(slug=slug)
        monday = week_start(parse_day(request.data.get("week"), timezone.localdate()))
        action = request.data.get("action", "submit")
        record, _ = TimesheetWeek.objects.get_or_create(workspace=workspace, member=request.user, week_start=monday)
        if action == "submit":
            if record.is_locked:
                return Response({"error": "This week is already submitted"}, status=status.HTTP_409_CONFLICT)
            if not week_item_minutes(record):
                return Response({"error": "Log some hours before submitting the week"}, status=400)
            with transaction.atomic():
                record.status = TimesheetWeek.Status.SUBMITTED
                record.submitted_at = timezone.now()
                record.save()
                # nobody needs to approve your hours on projects you administer, or anywhere as a workspace admin
                submit_week_items(
                    record,
                    approved_projects=project_ids_with_role(request.user, workspace.id, ADMIN_ROLE),
                    approve_all=is_workspace_admin(request.user, workspace.id),
                )
        elif action == "withdraw":
            if record.status != TimesheetWeek.Status.SUBMITTED:
                return Response(
                    {"error": "Only a submitted week that is not yet approved can be withdrawn"},
                    status=status.HTTP_409_CONFLICT,
                )
            with transaction.atomic():
                # items already approved stay approved unless their hours change
                TimesheetItemApproval.all_objects.filter(
                    week=record, status=TimesheetItemApproval.Status.SUBMITTED
                ).delete()
                record.status = TimesheetWeek.Status.DRAFT
                record.submitted_at = None
                record.save()
        else:
            return Response({"error": "action must be submit or withdraw"}, status=status.HTTP_400_BAD_REQUEST)
        return Response({"week_start": monday.isoformat(), **_week_payload(record)}, status=status.HTTP_200_OK)


class TimesheetReviewEndpoint(BaseAPIView):
    """
    GET  ?week=YYYY-MM-DD[&project=<id>]  -> the work item lines of that week you can review, everyone's
                                            week status (workspace admins), and lines waiting in other weeks
    POST {week, member_id, issue_ids?: [...], action: "approve" | "reject", note?}
         -> approve or send back those lines of a person's week (default: every line waiting for you)
    """

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER], level="WORKSPACE")
    def get(self, request, slug):
        workspace = Workspace.objects.get(slug=slug)
        monday = week_start(parse_day(request.query_params.get("week"), timezone.localdate()))
        only_project = _uuid(request.query_params.get("project"))
        reviewer = Reviewer(request.user, workspace.id)

        approvals = (
            TimesheetItemApproval.objects.filter(week__workspace_id=workspace.id)
            .exclude(week__status=TimesheetWeek.Status.DRAFT)
            .select_related("week")
        )
        if only_project:
            approvals = approvals.filter(project_id=only_project)
        approvals = list(approvals)
        leads = item_leads({a.issue_id for a in approvals})
        mine = [a for a in approvals if reviewer.can_review(leads, a.issue_id, a.project_id, a.week.member_id)]

        elsewhere = defaultdict(int)
        for approval in mine:
            if approval.week.week_start != monday and approval.status == TimesheetItemApproval.Status.SUBMITTED:
                elsewhere[approval.week.week_start] += 1
        this_week = [a for a in mine if a.week.week_start == monday]

        logs = defaultdict(dict)
        activity_minutes = defaultdict(lambda: defaultdict(int))
        for log in IssueWorkLog.objects.filter(
            workspace_id=workspace.id,
            day__gte=monday,
            day__lte=monday + timedelta(days=6),
            member_id__in={a.week.member_id for a in this_week},
            issue_id__in={a.issue_id for a in this_week},
        ).values("member_id", "issue_id", "day", "minutes", "note", "activity__name"):
            key = (log["member_id"], log["issue_id"])
            day = log["day"].isoformat()
            entry = logs[key].setdefault(day, {"minutes": 0, "note": ""})
            entry["minutes"] += log["minutes"]
            if log["note"]:
                entry["note"] = f"{entry['note']}\n{log['note']}".strip()
            activity_minutes[key][log["activity__name"] or ""] += log["minutes"]
        index = issue_index({a.project_id for a in this_week})
        parents = parents_in(index)
        items = []
        for approval in this_week:
            key = (approval.week.member_id, approval.issue_id)
            entries = logs.get(key, {})
            epic = epic_of(approval.issue_id, index, parents)
            items.append(
                {
                    "member_id": str(approval.week.member_id),
                    "issue": issue_summary(approval.issue_id, index)
                    or {"id": str(approval.issue_id), "identifier": "", "name": "Deleted"},
                    "project_id": str(approval.project_id),
                    "epic": issue_summary(epic, index) if epic and epic != approval.issue_id else None,
                    "minutes": sum(entry["minutes"] for entry in entries.values()),
                    "entries": entries,
                    "activities": [
                        {"name": name or None, "minutes": minutes}
                        for name, minutes in sorted(activity_minutes[key].items(), key=lambda item: -item[1])
                    ],
                    "approvers": sorted(
                        str(user) for user in approvers_of(leads, approval.issue_id, approval.week.member_id)
                    ),
                    **_approval_payload(approval),
                }
            )
        order = {"submitted": 0, "rejected": 1, "approved": 2}
        items.sort(key=lambda row: (order.get(row["status"], 9), row["member_id"], row["issue"]["identifier"]))

        people = []
        if reviewer.is_workspace_admin:
            members = WorkspaceMember.objects.filter(
                workspace_id=workspace.id, is_active=True, role__gte=MEMBER_ROLE, member__is_bot=False
            ).values_list("member_id", flat=True)
            logged = dict(
                IssueWorkLog.objects.filter(
                    workspace_id=workspace.id, day__gte=monday, day__lte=monday + timedelta(days=6)
                )
                .values_list("member_id")
                .annotate(total=Sum("minutes"))
                .values_list("member_id", "total")
            )
            records = {
                r.member_id: r for r in TimesheetWeek.objects.filter(workspace_id=workspace.id, week_start=monday)
            }
            for member_id in set(members) | set(logged):
                people.append(
                    {
                        "member_id": str(member_id),
                        "hours": hours(logged.get(member_id, 0)),
                        **_week_payload(records.get(member_id)),
                    }
                )
            week_order = {"submitted": 0, "rejected": 1, "draft": 2, "approved": 3}
            people.sort(key=lambda row: (week_order.get(row["status"], 9), -row["hours"]))

        return Response(
            {
                "week_start": monday.isoformat(),
                "is_admin": reviewer.is_workspace_admin,
                "items": items,
                "people": people,
                "waiting_elsewhere": [
                    {"week_start": week.isoformat(), "items": count} for week, count in sorted(elsewhere.items())
                ],
            },
            status=status.HTTP_200_OK,
        )

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER], level="WORKSPACE")
    def post(self, request, slug):
        workspace = Workspace.objects.get(slug=slug)
        monday = week_start(parse_day(request.data.get("week"), timezone.localdate()))
        action = request.data.get("action")
        if action not in ("approve", "reject"):
            return Response({"error": "action must be approve or reject"}, status=status.HTTP_400_BAD_REQUEST)
        note = str(request.data.get("note") or "").strip()[:2000]
        if action == "reject" and not note:
            return Response({"error": "Say what to change when sending hours back"}, status=400)
        record = _week_record(workspace.id, _uuid(request.data.get("member_id")), monday)
        if record is None or record.status == TimesheetWeek.Status.DRAFT:
            return Response({"error": "That week has not been submitted"}, status=status.HTTP_409_CONFLICT)

        reviewer = Reviewer(request.user, workspace.id)
        rows = list(TimesheetItemApproval.objects.filter(week=record))
        leads = item_leads({row.issue_id for row in rows})

        def allowed(row):
            return reviewer.can_review(leads, row.issue_id, row.project_id, record.member_id)

        requested = request.data.get("issue_ids")
        if requested is None and request.data.get("issue_id"):
            requested = [request.data.get("issue_id")]
        if requested is not None:
            wanted = {_uuid(value) for value in requested if value}
            rows = [row for row in rows if row.issue_id in wanted]
            if not rows or len(rows) != len(wanted):
                return Response({"error": "Those work items are not in this week"}, status=400)
            if not all(allowed(row) for row in rows):
                return Response(
                    {"error": "Only the work item's lead, a lead of its module, or an admin can review it"},
                    status=status.HTTP_403_FORBIDDEN,
                )
            reviewable = (
                (TimesheetItemApproval.Status.SUBMITTED, TimesheetItemApproval.Status.REJECTED)
                if action == "approve"
                else (TimesheetItemApproval.Status.SUBMITTED, TimesheetItemApproval.Status.APPROVED)
            )
        else:
            rows = [row for row in rows if allowed(row)]
            reviewable = (TimesheetItemApproval.Status.SUBMITTED,)
        rows = [row for row in rows if row.status in reviewable]
        if not rows:
            return Response({"error": "Nothing waiting for you to review"}, status=status.HTTP_409_CONFLICT)

        logged = week_item_minutes(record)
        now = timezone.now()
        with transaction.atomic():
            for row in rows:
                if action == "approve":
                    row.status = TimesheetItemApproval.Status.APPROVED
                    row.minutes = logged.get(row.issue_id, 0)
                else:
                    row.status = TimesheetItemApproval.Status.REJECTED
                row.reviewed_by, row.reviewed_at, row.note = request.user, now, note
                row.save()
            refresh_week_status(record)
        return Response(
            {
                "week_start": monday.isoformat(),
                "member_id": str(record.member_id),
                "reviewed": len(rows),
                **_week_payload(record),
            },
            status=status.HTTP_200_OK,
        )


class TimesheetReportEndpoint(BaseAPIView):
    """GET ?from=&to=[&member=<id>][&project=<id>] -> hours by person, epic, activity, project, week, day and
    work item. Workspace admins see every project; project admins see their projects; everyone else only
    their own hours."""

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER], level="WORKSPACE")
    def get(self, request, slug):
        workspace = Workspace.objects.get(slug=slug)
        today = timezone.localdate()
        end = parse_day(request.query_params.get("to"), today)
        start = parse_day(request.query_params.get("from"), week_start(end) - timedelta(weeks=7))
        if start > end:
            start, end = end, start
        if (end - start).days > 366:
            start = end - timedelta(days=366)

        is_admin = is_workspace_admin(request.user, workspace.id)
        member_projects = project_ids_with_role(request.user, workspace.id, MEMBER_ROLE)
        if is_admin:
            visible = set(workspace.workspace_project.filter(archived_at__isnull=True).values_list("id", flat=True))
            full = visible
        else:
            visible = member_projects
            full = project_ids_with_role(request.user, workspace.id, ADMIN_ROLE)
        only_project = _uuid(request.query_params.get("project"))
        projects = {only_project} & visible if only_project else visible

        member = request.query_params.get("member") or None
        # outside the projects you administer you only see your own hours
        if not projects <= full:
            member = str(request.user.id)
        report = build_report(workspace.id, projects, start, end, member)
        report["scope"] = "member" if member == str(request.user.id) and not projects <= full else "project"
        report["can_review"] = bool(full)
        return Response(report, status=status.HTTP_200_OK)


class TimesheetActivityEndpoint(BaseAPIView):
    """
    GET                                  -> the project's activities (inactive ones too, for admins)
    POST {name} | {preset: "presales"}   -> add one, or the presales set (project admins)
    PATCH <id>/ {name?, sort_order?, is_active?}
    DELETE <id>/                         -> remove it; one with hours logged is switched off instead
    """

    permission_classes = [ProjectEntityPermission]

    def _payload(self, project_id):
        used = set(
            IssueWorkLog.objects.filter(project_id=project_id, activity__isnull=False).values_list(
                "activity_id", flat=True
            )
        )
        return [
            {
                "id": str(row.id),
                "name": row.name,
                "sort_order": row.sort_order,
                "is_active": row.is_active,
                "in_use": row.id in used,
            }
            for row in TimesheetActivity.objects.filter(project_id=project_id)
        ]

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER])
    def get(self, request, slug, project_id):
        return Response(self._payload(project_id), status=status.HTTP_200_OK)

    @allow_permission([ROLE.ADMIN])
    def post(self, request, slug, project_id):
        existing = {
            name.lower()
            for name in TimesheetActivity.objects.filter(project_id=project_id).values_list("name", flat=True)
        }
        top = TimesheetActivity.objects.filter(project_id=project_id).aggregate(top=Max("sort_order"))["top"] or 0
        if request.data.get("preset") == "presales":
            names = PRESALES_ACTIVITIES
        else:
            name = str(request.data.get("name") or "").strip()[:255]
            if not name:
                return Response({"error": "Name the activity"}, status=status.HTTP_400_BAD_REQUEST)
            if name.lower() in existing:
                return Response({"error": "That activity already exists"}, status=status.HTTP_409_CONFLICT)
            names = [name]
        for offset, name in enumerate(names, start=1):
            if name.lower() in existing:
                continue
            TimesheetActivity.objects.create(project_id=project_id, name=name, sort_order=top + offset * 1000)
        return Response(self._payload(project_id), status=status.HTTP_201_CREATED)

    @allow_permission([ROLE.ADMIN])
    def patch(self, request, slug, project_id, pk):
        activity = TimesheetActivity.objects.filter(project_id=project_id, pk=pk).first()
        if activity is None:
            return Response({"error": "Activity not found"}, status=status.HTTP_404_NOT_FOUND)
        if "name" in request.data:
            name = str(request.data.get("name") or "").strip()[:255]
            if not name:
                return Response({"error": "Name the activity"}, status=status.HTTP_400_BAD_REQUEST)
            if (
                TimesheetActivity.objects.filter(project_id=project_id, name__iexact=name)
                .exclude(pk=activity.pk)
                .exists()
            ):
                return Response({"error": "That activity already exists"}, status=status.HTTP_409_CONFLICT)
            activity.name = name
        if "sort_order" in request.data:
            try:
                activity.sort_order = float(request.data.get("sort_order"))
            except (TypeError, ValueError):
                return Response({"error": "sort_order must be a number"}, status=status.HTTP_400_BAD_REQUEST)
        if "is_active" in request.data:
            activity.is_active = bool(request.data.get("is_active"))
        activity.save()
        return Response(self._payload(project_id), status=status.HTTP_200_OK)

    @allow_permission([ROLE.ADMIN])
    def delete(self, request, slug, project_id, pk):
        activity = TimesheetActivity.objects.filter(project_id=project_id, pk=pk).first()
        if activity is None:
            return Response({"error": "Activity not found"}, status=status.HTTP_404_NOT_FOUND)
        if IssueWorkLog.objects.filter(activity=activity).exists():
            activity.is_active = False
            activity.save(update_fields=["is_active", "updated_at"])
        else:
            TimesheetActivity.all_objects.filter(pk=activity.pk).delete()
        return Response(self._payload(project_id), status=status.HTTP_200_OK)


class IssueWorkLogEndpoint(BaseAPIView):
    """
    GET                                       -> time logged on this work item (and its sub-items)
    POST {day, minutes, activity_id?, note?}  -> add time to your own entry for that day and activity
    """

    permission_classes = [ProjectEntityPermission]

    def _issue(self, project_id, issue_id):
        return Issue.issue_objects.filter(project_id=project_id, pk=issue_id).first()

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST])
    def get(self, request, slug, project_id, issue_id):
        issue = self._issue(project_id, issue_id)
        if issue is None:
            return Response({"error": "Work item not found"}, status=status.HTTP_404_NOT_FOUND)
        logs = list(
            IssueWorkLog.objects.filter(issue=issue)
            .order_by("-day", "-created_at")
            .values("id", "member_id", "day", "minutes", "note", "activity__name")
        )
        # descendants within the project, for the roll-up
        children = defaultdict(list)
        for row in Issue.issue_objects.filter(project_id=project_id).values("id", "parent_id"):
            if row["parent_id"]:
                children[row["parent_id"]].append(row["id"])
        descendants, stack = [], list(children.get(issue.id, []))
        while stack:
            current = stack.pop()
            if current in descendants:
                continue
            descendants.append(current)
            stack.extend(children.get(current, []))
        sub_minutes = (
            IssueWorkLog.objects.filter(issue_id__in=descendants).aggregate(total=Sum("minutes"))["total"] or 0
            if descendants
            else 0
        )
        own = sum(log["minutes"] for log in logs)
        by_member = defaultdict(int)
        by_activity = defaultdict(int)
        for log in logs:
            by_member[log["member_id"]] += log["minutes"]
            by_activity[log["activity__name"]] += log["minutes"]
        return Response(
            {
                "minutes": own,
                "sub_item_minutes": sub_minutes,
                "total_minutes": own + sub_minutes,
                "by_member": [
                    {"member_id": str(member), "minutes": minutes}
                    for member, minutes in sorted(by_member.items(), key=lambda item: -item[1])
                ],
                "by_activity": [
                    {"activity": name, "minutes": minutes}
                    for name, minutes in sorted(by_activity.items(), key=lambda item: -item[1])
                ],
                "activities": active_activities([issue.project_id]).get(issue.project_id, []),
                "logs": [
                    {
                        "id": str(log["id"]),
                        "member_id": str(log["member_id"]),
                        "day": log["day"].isoformat(),
                        "minutes": log["minutes"],
                        "note": log["note"],
                        "activity": log["activity__name"],
                    }
                    for log in logs[:100]
                ],
            },
            status=status.HTTP_200_OK,
        )

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER])
    def post(self, request, slug, project_id, issue_id):
        issue = self._issue(project_id, issue_id)
        if issue is None:
            return Response({"error": "Work item not found"}, status=status.HTTP_404_NOT_FOUND)
        day = parse_day(request.data.get("day"), timezone.localdate())
        try:
            minutes = int(round(float(request.data.get("minutes") or 0)))
        except (TypeError, ValueError):
            minutes = 0
        if minutes <= 0 or minutes > MINUTES_PER_DAY:
            return Response({"error": "Log between a minute and 24 hours"}, status=status.HTTP_400_BAD_REQUEST)
        activity, error = _resolve_activity(
            issue, request.data.get("activity_id"), active_activities([issue.project_id])
        )
        if error:
            return Response({"error": error}, status=status.HTTP_400_BAD_REQUEST)
        record = _week_record(issue.workspace_id, request.user.id, week_start(day))
        if record and record.is_locked:
            return _locked_error()
        if _day_total(request.user, day) + minutes > MINUTES_PER_DAY:
            return Response({"error": f"More than 24 hours logged on {day.isoformat()}"}, status=400)
        existing = IssueWorkLog.objects.filter(issue=issue, member=request.user, day=day, activity=activity).first()
        note = request.data.get("note")
        note = note.strip() if isinstance(note, str) else ""
        if existing:
            existing.minutes += minutes
            if note:
                existing.note = f"{existing.note}\n{note}".strip()
            existing.save(update_fields=["minutes", "note", "updated_at"])
        else:
            IssueWorkLog.objects.create(
                project_id=project_id,
                issue=issue,
                member=request.user,
                activity=activity,
                day=day,
                minutes=minutes,
                note=note,
            )
        return self.get(request, slug=slug, project_id=project_id, issue_id=issue_id)


__all__ = [
    "TimesheetWeekEndpoint",
    "TimesheetSubmitEndpoint",
    "TimesheetReviewEndpoint",
    "TimesheetReportEndpoint",
    "TimesheetActivityEndpoint",
    "IssueWorkLogEndpoint",
]


def _summary_payload(rows, notes, *, written_by, stale, generated_at, monday):
    """The week as OSI rows, each day with its hours, note and the work items behind it."""
    friday = (monday + timedelta(days=4)).isoformat()
    return {
        "week_start": monday.isoformat(),
        "days": [(monday + timedelta(days=i)).isoformat() for i in range(7)],
        # ready once Friday has hours, or the week is over
        "ready": any(friday in row["days"] for row in rows) or timezone.localdate() > monday + timedelta(days=4),
        "ai_available": bool(os.environ.get("ANTHROPIC_API_KEY")),
        "written_by": written_by,
        "stale": stale,
        "generated_at": generated_at,
        "default_osi_project": DEFAULT_OSI_PROJECT,
        "rows": [
            {
                "key": row["key"],
                "osi_project": row["osi_project"],
                "osi_task": row["osi_task"],
                "minutes": row["minutes"],
                "days": {
                    day: {
                        "minutes": entry["minutes"],
                        "note": notes.get(f"{row['key']}|{day}", ""),
                        "items": [
                            {key: item[key] for key in ("identifier", "name", "project", "activity", "minutes")}
                            for item in entry["items"]
                        ],
                    }
                    for day, entry in row["days"].items()
                },
            }
            for row in rows
        ],
    }


class TimesheetSummaryEndpoint(BaseAPIView):
    """
    GET  ?week=YYYY-MM-DD  -> your week as OSI timesheet rows, with the notes written last time (or plain
                              ones listing the work items, until they are written)
    POST {week}            -> write the notes with Claude
    """

    def _rows(self, request, slug):
        workspace = Workspace.objects.get(slug=slug)
        source = request.query_params.get("week") if request.method == "GET" else request.data.get("week")
        monday = week_start(parse_day(source, timezone.localdate()))
        rows = build_week(workspace.id, request.user.id, monday)
        return workspace, monday, rows

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER], level="WORKSPACE")
    def get(self, request, slug):
        workspace, monday, rows = self._rows(request, slug)
        cached = TimesheetWeekSummary.objects.filter(
            workspace_id=workspace.id, member_id=request.user.id, week_start=monday
        ).first()
        current = cached is not None and cached.fingerprint == fingerprint(rows)
        return Response(
            _summary_payload(
                rows,
                cached.notes if current else fallback_notes(rows),
                written_by=cached.model if current else "",
                stale=cached is not None and not current,
                generated_at=cached.updated_at if cached else None,
                monday=monday,
            ),
            status=status.HTTP_200_OK,
        )

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER], level="WORKSPACE")
    def post(self, request, slug):
        workspace, monday, rows = self._rows(request, slug)
        if not rows:
            return Response({"error": "No hours logged this week"}, status=status.HTTP_400_BAD_REQUEST)
        notes, model = write_notes(rows)
        generated_at = None
        if model:
            cached, _ = TimesheetWeekSummary.objects.update_or_create(
                workspace_id=workspace.id,
                member_id=request.user.id,
                week_start=monday,
                defaults={"fingerprint": fingerprint(rows), "notes": notes, "model": model},
            )
            generated_at = cached.updated_at
        return Response(
            _summary_payload(rows, notes, written_by=model, stale=False, generated_at=generated_at, monday=monday),
            status=status.HTTP_200_OK if model else status.HTTP_503_SERVICE_UNAVAILABLE,
        )


class TimesheetProjectSettingEndpoint(BaseAPIView):
    """
    GET                         -> where the project's hours go in OSI's timesheet tool
    PUT {osi_project, osi_task} -> change it (project admins); blank means the default
    """

    permission_classes = [ProjectEntityPermission]

    def _payload(self, project_id):
        setting = TimesheetProjectSetting.objects.filter(project_id=project_id).first()
        return {
            "osi_project": setting.osi_project if setting else "",
            "osi_task": setting.osi_task if setting else "",
            "default_osi_project": DEFAULT_OSI_PROJECT,
        }

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER])
    def get(self, request, slug, project_id):
        return Response(self._payload(project_id), status=status.HTTP_200_OK)

    @allow_permission([ROLE.ADMIN])
    def put(self, request, slug, project_id):
        values = {field: str(request.data.get(field) or "").strip()[:255] for field in ("osi_project", "osi_task")}
        setting = TimesheetProjectSetting.objects.filter(project_id=project_id).first()
        if setting is None:
            TimesheetProjectSetting.objects.create(project_id=project_id, **values)
        else:
            for field, value in values.items():
                setattr(setting, field, value)
            setting.save()
        return Response(self._payload(project_id), status=status.HTTP_200_OK)
