# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Timesheets: log hours against work items, submit the week, and each work item's hours are approved by
that item's lead or a lead of one of its modules (project admins can always act, and their own weeks are
approved on submit). Reports for everyone, scoped to your own hours unless you are an admin."""

# Python imports
import uuid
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
from plane.db.models import (
    Issue,
    IssueAssignee,
    IssueWorkLog,
    ProjectMember,
    TimesheetItemApproval,
    TimesheetWeek,
)
from plane.db.models.timesheet import MINUTES_PER_DAY
from plane.utils.timesheets import (
    ADMIN_ROLE,
    MEMBER_ROLE,
    approvers_of,
    build_report,
    epic_of,
    hours,
    issue_index,
    issue_summary,
    item_leads,
    parents_in,
    parse_day,
    project_role,
    refresh_week_status,
    submit_week_items,
    week_item_minutes,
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


def _uuid(value):
    try:
        return uuid.UUID(str(value))
    except (TypeError, ValueError):
        return None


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

        record = _week_record(project_id, member_id, monday)
        approvals = (
            {a.issue_id: a for a in TimesheetItemApproval.objects.filter(week=record)} if record is not None else {}
        )
        leads = item_leads(project_id, rows.keys())
        for issue_id, row in rows.items():
            approval = approvals.get(issue_id)
            row["approval"] = _approval_payload(approval) if approval else None
            row["approvers"] = sorted(str(user) for user in approvers_of(leads, issue_id, _uuid(member_id)))

        by_day = defaultdict(int)
        for row in rows.values():
            for day, entry in row["entries"].items():
                by_day[day] += entry["minutes"]

        return Response(
            {
                "week_start": monday.isoformat(),
                "days": [d.isoformat() for d in days],
                "member_id": member_id,
                **_week_payload(record),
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
            is_admin = project_role(request.user, project_id) >= ADMIN_ROLE
            with transaction.atomic():
                record.status = TimesheetWeek.Status.SUBMITTED
                record.submitted_at = timezone.now()
                record.save()
                # a project admin's own hours need no one else's approval
                submit_week_items(record, auto_approve_by=request.user if is_admin else None)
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
    GET  ?week=YYYY-MM-DD  -> the work item lines of that week you can approve (admins: all of them, plus
                              everyone's week status), and how many lines wait for you in other weeks
    POST {week, member_id, issue_ids?: [...], action: "approve" | "reject", note?}
         -> approve or send back those lines of a person's week (default: every line waiting for you)
    """

    permission_classes = [ProjectEntityPermission]

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER])
    def get(self, request, slug, project_id):
        monday = week_start(parse_day(request.query_params.get("week"), timezone.localdate()))
        is_admin = project_role(request.user, project_id) >= ADMIN_ROLE
        me = request.user.id

        approvals = list(
            TimesheetItemApproval.objects.filter(project_id=project_id)
            .exclude(week__status=TimesheetWeek.Status.DRAFT)
            .select_related("week")
        )
        leads = item_leads(project_id, {a.issue_id for a in approvals})

        def can_review(approval):
            return is_admin or me in approvers_of(leads, approval.issue_id, approval.week.member_id)

        mine = [a for a in approvals if can_review(a)]
        elsewhere = defaultdict(int)
        for approval in mine:
            if approval.week.week_start != monday and approval.status == TimesheetItemApproval.Status.SUBMITTED:
                elsewhere[approval.week.week_start] += 1
        this_week = [a for a in mine if a.week.week_start == monday]

        logs = defaultdict(dict)
        for log in IssueWorkLog.objects.filter(
            project_id=project_id,
            day__gte=monday,
            day__lte=monday + timedelta(days=6),
            member_id__in={a.week.member_id for a in this_week},
        ).values("member_id", "issue_id", "day", "minutes", "note"):
            logs[(log["member_id"], log["issue_id"])][log["day"].isoformat()] = {
                "minutes": log["minutes"],
                "note": log["note"],
            }
        index = issue_index(project_id)
        parents = parents_in(index)
        items = []
        for approval in this_week:
            entries = logs.get((approval.week.member_id, approval.issue_id), {})
            epic = epic_of(approval.issue_id, index, parents)
            items.append(
                {
                    "member_id": str(approval.week.member_id),
                    "issue": issue_summary(approval.issue_id, index)
                    or {"id": str(approval.issue_id), "identifier": "", "name": "Deleted"},
                    "epic": issue_summary(epic, index) if epic and epic != approval.issue_id else None,
                    "minutes": sum(entry["minutes"] for entry in entries.values()),
                    "entries": entries,
                    "approvers": sorted(
                        str(user) for user in approvers_of(leads, approval.issue_id, approval.week.member_id)
                    ),
                    **_approval_payload(approval),
                }
            )
        order = {"submitted": 0, "rejected": 1, "approved": 2}
        items.sort(key=lambda row: (order.get(row["status"], 9), row["member_id"], row["issue"]["identifier"]))

        people = []
        if is_admin:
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
                "is_admin": is_admin,
                "items": items,
                "people": people,
                "waiting_elsewhere": [
                    {"week_start": week.isoformat(), "items": count} for week, count in sorted(elsewhere.items())
                ],
            },
            status=status.HTTP_200_OK,
        )

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER])
    def post(self, request, slug, project_id):
        monday = week_start(parse_day(request.data.get("week"), timezone.localdate()))
        action = request.data.get("action")
        if action not in ("approve", "reject"):
            return Response({"error": "action must be approve or reject"}, status=status.HTTP_400_BAD_REQUEST)
        note = str(request.data.get("note") or "").strip()[:2000]
        if action == "reject" and not note:
            return Response({"error": "Say what to change when sending hours back"}, status=400)
        record = _week_record(project_id, _uuid(request.data.get("member_id")), monday)
        if record is None or record.status == TimesheetWeek.Status.DRAFT:
            return Response({"error": "That week has not been submitted"}, status=status.HTTP_409_CONFLICT)

        is_admin = project_role(request.user, project_id) >= ADMIN_ROLE
        rows = list(TimesheetItemApproval.objects.filter(week=record))
        leads = item_leads(project_id, {row.issue_id for row in rows})

        def allowed(row):
            return is_admin or request.user.id in approvers_of(leads, row.issue_id, record.member_id)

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
                    {"error": "Only the work item's lead, a lead of its module, or a project admin can review it"},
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
