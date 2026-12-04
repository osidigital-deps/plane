# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Timesheets: log hours against work items, submit the week, admins approve and see the reports."""

# Python imports
from collections import defaultdict
from datetime import timedelta

# Django imports
from django.db import transaction
from django.db.models import Sum
from django.utils import timezone

# Third party imports
from rest_framework import status
from rest_framework.response import Response

# Module imports
from . import BaseAPIView
from plane.app.permissions import ROLE, ProjectEntityPermission, allow_permission
from plane.db.models import Issue, IssueAssignee, IssueWorkLog, ProjectMember, TimesheetWeek
from plane.db.models.timesheet import MINUTES_PER_DAY
from plane.utils.timesheets import (
    ADMIN_ROLE,
    MEMBER_ROLE,
    build_report,
    epic_of,
    hours,
    issue_index,
    issue_summary,
    parents_in,
    parse_day,
    project_role,
    week_start,
)

CLOSED_GROUPS = ("completed", "cancelled")


def _week_record(project_id, member_id, monday):
    return TimesheetWeek.objects.filter(project_id=project_id, member_id=member_id, week_start=monday).first()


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


def _locked_error():
    return Response(
        {"error": "This week has been submitted. Withdraw it (or ask an admin to send it back) to change it."},
        status=status.HTTP_409_CONFLICT,
    )


def save_minutes(project_id, issue, member, day, minutes, note=None):
    """Set (not add) a person's minutes on a work item for a day; 0 removes the entry."""
    existing = IssueWorkLog.objects.filter(issue=issue, member=member, day=day).first()
    if minutes <= 0:
        if existing:
            IssueWorkLog.objects.filter(pk=existing.pk).delete()
        return None
    if existing:
        existing.minutes = minutes
        if note is not None:
            existing.note = note
        existing.save(update_fields=["minutes", "note", "updated_at"])
        return existing
    return IssueWorkLog.objects.create(
        project_id=project_id, issue=issue, member=member, day=day, minutes=minutes, note=note or ""
    )


def _day_total(member, day, excluding_issue=None):
    logs = IssueWorkLog.objects.filter(member=member, day=day)
    if excluding_issue:
        logs = logs.exclude(issue_id=excluding_issue)
    return logs.aggregate(total=Sum("minutes"))["total"] or 0


class TimesheetWeekEndpoint(BaseAPIView):
    """
    GET  ?week=YYYY-MM-DD[&member=<id>]  -> one person's week: rows per work item, days, status
    PUT  {week, entries: [{issue_id, day, minutes, note?}]}  -> set your own hours (0 clears)
    """

    permission_classes = [ProjectEntityPermission]

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER])
    def get(self, request, slug, project_id):
        monday = week_start(parse_day(request.query_params.get("week"), timezone.localdate()))
        member_id = request.query_params.get("member") or str(request.user.id)
        if member_id != str(request.user.id) and project_role(request.user, project_id) < ADMIN_ROLE:
            return Response({"error": "Only project admins can see other people's timesheets"}, status=403)
        return self._week(request, project_id, monday, member_id)

    def _week(self, request, project_id, monday, member_id):
        days = [monday + timedelta(days=i) for i in range(7)]
        logs = IssueWorkLog.objects.filter(
            project_id=project_id, member_id=member_id, day__gte=days[0], day__lte=days[-1]
        ).values("issue_id", "day", "minutes", "note")
        index = issue_index(project_id)
        parents = parents_in(index)

        rows = {}
        for log in logs:
            row = rows.get(log["issue_id"])
            if row is None:
                epic = epic_of(log["issue_id"], index, parents)
                row = rows[log["issue_id"]] = {
                    **(
                        issue_summary(log["issue_id"], index)
                        or {"id": str(log["issue_id"]), "identifier": "", "name": "Deleted"}
                    ),
                    "epic": issue_summary(epic, index) if epic and epic != log["issue_id"] else None,
                    "state_group": (index.get(log["issue_id"]) or {}).get("state__group"),
                    "entries": {},
                    "minutes": 0,
                }
            row["entries"][log["day"].isoformat()] = {"minutes": log["minutes"], "note": log["note"]}
            row["minutes"] += log["minutes"]

        # work items to pick from: open ones, yours first
        mine = set(
            IssueAssignee.objects.filter(project_id=project_id, assignee_id=member_id).values_list(
                "issue_id", flat=True
            )
        ) | set(Issue.issue_objects.filter(project_id=project_id, lead_id=member_id).values_list("id", flat=True))
        candidates = []
        for issue_id, row in index.items():
            if row["state__group"] in CLOSED_GROUPS or issue_id in rows or not row["is_open_item"]:
                continue
            epic = epic_of(issue_id, index, parents)
            candidates.append(
                {
                    **issue_summary(issue_id, index),
                    "epic": issue_summary(epic, index) if epic and epic != issue_id else None,
                    "mine": issue_id in mine,
                }
            )
        candidates.sort(key=lambda row: (not row["mine"], row["identifier"]))

        by_day = defaultdict(int)
        for row in rows.values():
            for day, entry in row["entries"].items():
                by_day[day] += entry["minutes"]

        return Response(
            {
                "week_start": monday.isoformat(),
                "days": [d.isoformat() for d in days],
                "member_id": member_id,
                **_week_payload(_week_record(project_id, member_id, monday)),
                "rows": sorted(rows.values(), key=lambda row: row["identifier"]),
                "candidates": candidates[:500],
                "day_totals": {d.isoformat(): by_day[d.isoformat()] for d in days},
                "total_minutes": sum(by_day.values()),
                "can_review": project_role(request.user, project_id) >= ADMIN_ROLE,
            },
            status=status.HTTP_200_OK,
        )

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER])
    def put(self, request, slug, project_id):
        monday = week_start(parse_day(request.data.get("week"), timezone.localdate()))
        record = _week_record(project_id, request.user.id, monday)
        if record and record.is_locked:
            return _locked_error()
        entries = request.data.get("entries") or []
        if not isinstance(entries, list) or not entries:
            return Response({"error": "entries is required"}, status=status.HTTP_400_BAD_REQUEST)

        issue_ids = {str(entry.get("issue_id")) for entry in entries}
        issues = {str(i.id): i for i in Issue.issue_objects.filter(project_id=project_id, pk__in=issue_ids)}
        cleaned = []
        for entry in entries:
            issue = issues.get(str(entry.get("issue_id")))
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
            note = entry.get("note")
            cleaned.append((issue, day, minutes, note if isinstance(note, str) else None))

        with transaction.atomic():
            for issue, day, minutes, note in cleaned:
                save_minutes(project_id, issue, request.user, day, minutes, note)
            for day in {day for _, day, _, _ in cleaned}:
                if _day_total(request.user, day) > MINUTES_PER_DAY:
                    transaction.set_rollback(True)
                    return Response(
                        {"error": f"More than 24 hours logged on {day.isoformat()}"},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
        return self._week(request, project_id, monday, str(request.user.id))


class TimesheetSubmitEndpoint(BaseAPIView):
    """POST {week, action: "submit" | "withdraw"} for your own week."""

    permission_classes = [ProjectEntityPermission]

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER])
    def post(self, request, slug, project_id):
        monday = week_start(parse_day(request.data.get("week"), timezone.localdate()))
        action = request.data.get("action", "submit")
        record, _ = TimesheetWeek.objects.get_or_create(project_id=project_id, member=request.user, week_start=monday)
        if action == "submit":
            if record.is_locked:
                return Response({"error": "This week is already submitted"}, status=status.HTTP_409_CONFLICT)
            logged = IssueWorkLog.objects.filter(
                project_id=project_id, member=request.user, day__gte=monday, day__lte=monday + timedelta(days=6)
            ).exists()
            if not logged:
                return Response({"error": "Log some hours before submitting the week"}, status=400)
            record.status = TimesheetWeek.Status.SUBMITTED
            record.submitted_at = timezone.now()
        elif action == "withdraw":
            if record.status != TimesheetWeek.Status.SUBMITTED:
                return Response(
                    {"error": "Only a submitted week that is not yet approved can be withdrawn"},
                    status=status.HTTP_409_CONFLICT,
                )
            record.status = TimesheetWeek.Status.DRAFT
            record.submitted_at = None
        else:
            return Response({"error": "action must be submit or withdraw"}, status=status.HTTP_400_BAD_REQUEST)
        record.save()
        return Response({"week_start": monday.isoformat(), **_week_payload(record)}, status=status.HTTP_200_OK)


class TimesheetReviewEndpoint(BaseAPIView):
    """
    GET  ?week=YYYY-MM-DD           -> everyone's status and hours for the week (admins)
    POST {week, member_id, action: "approve" | "reject", note?}
    """

    permission_classes = [ProjectEntityPermission]

    @allow_permission([ROLE.ADMIN])
    def get(self, request, slug, project_id):
        monday = week_start(parse_day(request.query_params.get("week"), timezone.localdate()))
        members = ProjectMember.objects.filter(
            project_id=project_id, is_active=True, role__gte=MEMBER_ROLE
        ).values_list("member_id", flat=True)
        logged = dict(
            IssueWorkLog.objects.filter(project_id=project_id, day__gte=monday, day__lte=monday + timedelta(days=6))
            .values_list("member_id")
            .annotate(total=Sum("minutes"))
            .values_list("member_id", "total")
        )
        records = {r.member_id: r for r in TimesheetWeek.objects.filter(project_id=project_id, week_start=monday)}
        people = []
        for member_id in set(members) | set(logged):
            people.append(
                {
                    "member_id": str(member_id),
                    "hours": hours(logged.get(member_id, 0)),
                    **_week_payload(records.get(member_id)),
                }
            )
        order = {"submitted": 0, "rejected": 1, "draft": 2, "approved": 3}
        people.sort(key=lambda row: (order.get(row["status"], 9), -row["hours"]))
        return Response({"week_start": monday.isoformat(), "people": people}, status=status.HTTP_200_OK)

    @allow_permission([ROLE.ADMIN])
    def post(self, request, slug, project_id):
        monday = week_start(parse_day(request.data.get("week"), timezone.localdate()))
        action = request.data.get("action")
        record = _week_record(project_id, request.data.get("member_id"), monday)
        if record is None or record.status not in (TimesheetWeek.Status.SUBMITTED, TimesheetWeek.Status.APPROVED):
            return Response({"error": "That week has not been submitted"}, status=status.HTTP_409_CONFLICT)
        if action == "approve":
            record.status = TimesheetWeek.Status.APPROVED
        elif action == "reject":
            record.status = TimesheetWeek.Status.REJECTED
        else:
            return Response({"error": "action must be approve or reject"}, status=status.HTTP_400_BAD_REQUEST)
        record.reviewed_by = request.user
        record.reviewed_at = timezone.now()
        record.review_note = str(request.data.get("note") or "")[:2000]
        record.save()
        return Response(
            {"week_start": monday.isoformat(), "member_id": str(record.member_id), **_week_payload(record)},
            status=status.HTTP_200_OK,
        )


class TimesheetReportEndpoint(BaseAPIView):
    """GET ?from=YYYY-MM-DD&to=YYYY-MM-DD[&member=<id>] -> hours by person, epic, week, day and work item.
    Admins see everyone; members see only their own hours."""

    permission_classes = [ProjectEntityPermission]

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER])
    def get(self, request, slug, project_id):
        today = timezone.localdate()
        end = parse_day(request.query_params.get("to"), today)
        start = parse_day(request.query_params.get("from"), week_start(end) - timedelta(weeks=7))
        if start > end:
            start, end = end, start
        if (end - start).days > 366:
            start = end - timedelta(days=366)
        is_admin = project_role(request.user, project_id) >= ADMIN_ROLE
        member = request.query_params.get("member") or None
        if not is_admin:
            member = str(request.user.id)
        report = build_report(project_id, start, end, member)
        report["scope"] = "member" if member else "project"
        report["can_review"] = is_admin
        return Response(report, status=status.HTTP_200_OK)


class IssueWorkLogEndpoint(BaseAPIView):
    """
    GET                         -> time logged on this work item (and on its sub-items, for epics)
    POST {day, minutes, note?}  -> add time to your own entry for that day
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
            .values("id", "member_id", "day", "minutes", "note")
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
        for log in logs:
            by_member[log["member_id"]] += log["minutes"]
        return Response(
            {
                "minutes": own,
                "sub_item_minutes": sub_minutes,
                "total_minutes": own + sub_minutes,
                "by_member": [
                    {"member_id": str(member), "minutes": minutes}
                    for member, minutes in sorted(by_member.items(), key=lambda item: -item[1])
                ],
                "logs": [
                    {**log, "id": str(log["id"]), "member_id": str(log["member_id"]), "day": log["day"].isoformat()}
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
        record = _week_record(project_id, request.user.id, week_start(day))
        if record and record.is_locked:
            return _locked_error()
        if _day_total(request.user, day) + minutes > MINUTES_PER_DAY:
            return Response({"error": f"More than 24 hours logged on {day.isoformat()}"}, status=400)
        existing = IssueWorkLog.objects.filter(issue=issue, member=request.user, day=day).first()
        note = request.data.get("note")
        note = note.strip() if isinstance(note, str) else ""
        if existing:
            existing.minutes += minutes
            if note:
                existing.note = f"{existing.note}\n{note}".strip()
            existing.save(update_fields=["minutes", "note", "updated_at"])
        else:
            IssueWorkLog.objects.create(
                project_id=project_id, issue=issue, member=request.user, day=day, minutes=minutes, note=note
            )
        return self.get(request, slug=slug, project_id=project_id, issue_id=issue_id)


__all__ = [
    "TimesheetWeekEndpoint",
    "TimesheetSubmitEndpoint",
    "TimesheetReviewEndpoint",
    "TimesheetReportEndpoint",
    "IssueWorkLogEndpoint",
]
