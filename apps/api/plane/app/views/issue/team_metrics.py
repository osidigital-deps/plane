# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Leads, holds and team metrics (fork feature).

A work item has a *lead* (who owns it and hands it to their team) and assignees (who do it).
When something more urgent comes up, the work item is moved to the "On hold" state and,
optionally, linked to the work item that pushed it aside (``held_for``). Time spent on hold
is not counted as delay.

Everything here is derived from work item history (state activity), so it also works for
work items that changed state before this feature existed.

- incoming: work items created in the window
- completed: work items completed in the window
- due in window: work items whose due date falls in the window (up to today), not cancelled
  - delayed: finished (or still open) after the due date pushed out by the days spent on hold
  - re-prioritized: late against the original due date, on time once hold days are added
  - on time: the rest
- parallel work: for each person, how many of their work items were in a "started" state
  at the same time (average while they had something in progress, and the peak)
"""

# Python imports
import json
import math
from collections import defaultdict
from datetime import datetime, time, timedelta, timezone as dt_timezone

# Django imports
from django.core.serializers.json import DjangoJSONEncoder
from django.utils import timezone

# Third Party imports
from rest_framework import status
from rest_framework.response import Response

# Module imports
from .. import BaseAPIView
from plane.app.permissions import ROLE, ProjectBasePermission, allow_permission
from plane.app.serializers import IssueCreateSerializer
from plane.bgtasks.issue_activities_task import issue_activity
from plane.db.models import (
    ON_HOLD_STATE_NAME,
    Issue,
    IssueActivity,
    IssueAssignee,
    State,
)
from plane.utils.host import base_host

ALLOWED_WINDOWS = (7, 14, 30, 90)
ON_HOLD_COLOR = "#8B5CF6"


def _is_hold(state):
    return state is not None and state["name"].strip().lower() == ON_HOLD_STATE_NAME.lower()


def _overlap_seconds(start, end, window_start, window_end):
    begin = max(start, window_start)
    finish = min(end, window_end)
    return max((finish - begin).total_seconds(), 0)


def state_intervals(created_at, current_state_id, moves, now, predicate, states):
    """Intervals (start, end) during which the work item sat in a state matching ``predicate``.

    ``moves`` is the work item's state history, oldest first, as (when, old_state_id, new_state_id).
    A work item with no history has been in its current state since it was created.
    """
    intervals = []
    if moves:
        first_old = moves[0][1]
        current = first_old if first_old is not None else None
        entered = created_at
    else:
        current = current_state_id
        entered = created_at
    for when, _old, new in moves:
        if current is not None and predicate(states.get(current)):
            intervals.append((entered, when))
        current = new
        entered = when
    if current is not None and predicate(states.get(current)):
        intervals.append((entered, now))
    return [(s, e) for s, e in intervals if e > s]


def concurrency(intervals, window_start, window_end):
    """Average number of intervals open at once while at least one is open, and the peak."""
    events = []
    for start, end in intervals:
        start = max(start, window_start)
        end = min(end, window_end)
        if end > start:
            events.append((start, 1))
            events.append((end, -1))
    if not events:
        return 0.0, 0
    # ends before starts at the same instant, so back-to-back work does not look parallel
    events.sort(key=lambda e: (e[0], e[1]))
    running = 0
    peak = 0
    busy = 0.0
    weighted = 0.0
    last = events[0][0]
    for when, delta in events:
        span = (when - last).total_seconds()
        if running > 0:
            busy += span
            weighted += span * running
        running += delta
        peak = max(peak, running)
        last = when
    average = round(weighted / busy, 2) if busy else 0.0
    return average, peak


def classify_due(target_date, finished_at, now, hold_intervals, cancelled):
    """Return "delayed", "reprioritized", "on_time" or None (not due / cancelled), and days late."""
    if target_date is None or cancelled:
        return None, 0
    end = finished_at or now
    end_date = end.date()
    if end_date <= target_date:
        return "on_time", 0
    held_seconds = sum(max((min(e, end) - s).total_seconds(), 0) for s, e in hold_intervals)
    held_days = math.ceil(held_seconds / 86400) if held_seconds else 0
    adjusted_due = target_date + timedelta(days=held_days)
    if end_date <= adjusted_due:
        return "reprioritized", 0
    return "delayed", (end_date - adjusted_due).days


def _identifier(issue):
    return f"{issue['project__identifier']}-{issue['sequence_id']}"


class TeamMetricsEndpoint(BaseAPIView):
    permission_classes = [ProjectBasePermission]

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST])
    def get(self, request, slug, project_id):
        try:
            days = int(request.query_params.get("days", 30))
        except ValueError:
            days = 30
        if days not in ALLOWED_WINDOWS:
            days = 30
        lead_filter = request.query_params.get("lead_id") or None
        now = timezone.now()
        since = now - timedelta(days=days)

        states = {
            s["id"]: s for s in State.all_state_objects.filter(project_id=project_id).values("id", "name", "group")
        }
        hold_state_ids = [sid for sid, s in states.items() if _is_hold(s)]

        issues_qs = Issue.issue_objects.filter(project_id=project_id)
        if lead_filter:
            issues_qs = issues_qs.filter(lead_id=lead_filter)
        issues = list(
            issues_qs.values(
                "id",
                "name",
                "sequence_id",
                "project__identifier",
                "created_at",
                "completed_at",
                "actual_end_date",
                "target_date",
                "state_id",
                "lead_id",
                "held_for_id",
            )
        )
        issue_ids = [i["id"] for i in issues]

        assignees = defaultdict(list)
        for issue_id, assignee_id in IssueAssignee.objects.filter(issue_id__in=issue_ids).values_list(
            "issue_id", "assignee_id"
        ):
            assignees[issue_id].append(assignee_id)

        moves = defaultdict(list)
        for issue_id, when, old, new in (
            IssueActivity.objects.filter(issue_id__in=issue_ids, field="state")
            .order_by("created_at")
            .values_list("issue_id", "created_at", "old_identifier", "new_identifier")
        ):
            moves[issue_id].append((when, old, new))

        held_for_by_issue = defaultdict(list)
        for issue_id, when, new in (
            IssueActivity.objects.filter(issue_id__in=issue_ids, field="held_for")
            .order_by("created_at")
            .values_list("issue_id", "created_at", "new_identifier")
        ):
            held_for_by_issue[issue_id].append((when, new))
        referenced = {
            row["id"]: row
            for row in Issue.all_objects.filter(
                pk__in={n for rows in held_for_by_issue.values() for _w, n in rows if n}
                | {i["held_for_id"] for i in issues if i["held_for_id"]}
            ).values("id", "name", "sequence_id", "project__identifier")
        }

        bucket_count = max(math.ceil(days / 7), 1)

        def bucket(when):
            return min(max(int((when - since).total_seconds() // (7 * 86400)), 0), bucket_count - 1)

        weekly = [
            {
                "week_start": (since + timedelta(days=7 * i)).date().isoformat(),
                "incoming": 0,
                "completed": 0,
                "delayed": 0,
                "holds": 0,
            }
            for i in range(bucket_count)
        ]

        def blank_row():
            return {
                "incoming": 0,
                "completed": 0,
                "open": 0,
                "due": 0,
                "on_time": 0,
                "delayed": 0,
                "reprioritized": 0,
                "days_late_total": 0,
                "on_hold_now": 0,
                "holds": 0,
                "held_days": 0.0,
            }

        totals = blank_row()
        by_lead = defaultdict(blank_row)
        by_assignee = defaultdict(blank_row)
        lead_started = defaultdict(list)
        lead_people = defaultdict(set)
        person_started = defaultdict(list)
        hold_log = []
        today = now.date()
        since_date = since.date()

        for issue in issues:
            state = states.get(issue["state_id"])
            group = state["group"] if state else None
            history = moves.get(issue["id"], [])
            holds = state_intervals(issue["created_at"], issue["state_id"], history, now, _is_hold, states)
            started = state_intervals(
                issue["created_at"],
                issue["state_id"],
                history,
                now,
                lambda s: s is not None and s["group"] == "started" and not _is_hold(s),
                states,
            )
            finished_at = issue["completed_at"] if group == "completed" else None
            rows = [totals, by_lead[issue["lead_id"]]] + [by_assignee[a] for a in assignees.get(issue["id"], [])]

            def add(key, value=1):
                for row in rows:
                    row[key] += value

            if issue["created_at"] >= since:
                add("incoming")
                weekly[bucket(issue["created_at"])]["incoming"] += 1
            if finished_at and finished_at >= since:
                add("completed")
                weekly[bucket(finished_at)]["completed"] += 1
            if group not in ("completed", "cancelled"):
                add("open")
            if _is_hold(state):
                add("on_hold_now")

            for start, end in holds:
                if end >= since:
                    add("held_days", round(_overlap_seconds(start, end, since, now) / 86400, 2))
                if start >= since:
                    add("holds")
                    weekly[bucket(start)]["holds"] += 1
                    reason = None
                    for when, new in held_for_by_issue.get(issue["id"], []):
                        if when <= start + timedelta(minutes=5):
                            reason = new
                    if reason is None and end == now:
                        reason = issue["held_for_id"]
                    held_for = referenced.get(reason)
                    hold_log.append(
                        {
                            "issue_id": issue["id"],
                            "identifier": _identifier(issue),
                            "name": issue["name"],
                            "lead_id": issue["lead_id"],
                            "assignee_ids": assignees.get(issue["id"], []),
                            "held_for": (
                                {
                                    "id": held_for["id"],
                                    "identifier": _identifier(held_for),
                                    "name": held_for["name"],
                                }
                                if held_for
                                else None
                            ),
                            "started_at": start,
                            "ended_at": None if end == now else end,
                            "days": round((end - start).total_seconds() / 86400, 1),
                        }
                    )

            target = issue["target_date"]
            if target is not None and since_date <= target <= today:
                # judge on-time against the recorded actual end date when there is one
                ended = finished_at
                if finished_at and issue["actual_end_date"]:
                    ended = datetime.combine(issue["actual_end_date"], time(23, 59, 59), tzinfo=dt_timezone.utc)
                verdict, days_late = classify_due(target, ended, now, holds, group == "cancelled")
                if verdict:
                    add("due")
                    add(verdict)
                    if verdict == "delayed":
                        add("days_late_total", days_late)
                        weekly[min(max((target - since_date).days // 7, 0), bucket_count - 1)]["delayed"] += 1

            lead_started[issue["lead_id"]].extend(started)
            for person in assignees.get(issue["id"], []):
                person_started[person].extend(started)
                if issue["lead_id"]:
                    lead_people[issue["lead_id"]].add(person)

        def finish(row):
            row["held_days"] = round(row["held_days"], 1)
            delayed = row.pop("days_late_total")
            row["avg_days_late"] = round(delayed / row["delayed"], 1) if row["delayed"] else None
            row["on_time_rate"] = round((row["on_time"] + row["reprioritized"]) / row["due"], 3) if row["due"] else None
            return row

        lead_rows = []
        for lead_id, row in by_lead.items():
            avg, peak = concurrency(lead_started[lead_id], since, now)
            lead_rows.append(
                {
                    "lead_id": lead_id,
                    "team_size": len(lead_people.get(lead_id, ())),
                    "avg_parallel": avg,
                    "peak_parallel": peak,
                    **finish(row),
                }
            )
        lead_rows.sort(key=lambda r: (r["lead_id"] is None, -(r["open"] + r["incoming"])))

        people_rows = []
        for person, row in by_assignee.items():
            avg, peak = concurrency(person_started[person], since, now)
            people_rows.append({"assignee_id": person, "avg_parallel": avg, "peak_parallel": peak, **finish(row)})
        people_rows.sort(key=lambda r: (-r["peak_parallel"], -r["open"]))

        all_started = [interval for rows in person_started.values() for interval in rows]
        avg_all, peak_all = concurrency(all_started, since, now)
        hold_log.sort(key=lambda h: h["started_at"], reverse=True)

        return Response(
            json.loads(
                json.dumps(
                    {
                        "days": days,
                        "lead_id": lead_filter,
                        "hold_state": ON_HOLD_STATE_NAME,
                        "hold_state_exists": bool(hold_state_ids),
                        "totals": {**finish(totals), "avg_parallel": avg_all, "peak_parallel": peak_all},
                        "weekly": weekly,
                        "leads": lead_rows,
                        "people": people_rows,
                        "holds": hold_log[:50],
                    },
                    cls=DjangoJSONEncoder,
                )
            )
        )


def ensure_hold_state(project_id, workspace_id):
    state = State.objects.filter(project_id=project_id, name__iexact=ON_HOLD_STATE_NAME).first()
    if state:
        return state
    started = State.objects.filter(project_id=project_id, group="started").order_by("sequence").first()
    sequence = (started.sequence - 500) if started else 30000
    return State.objects.create(
        name=ON_HOLD_STATE_NAME,
        color=ON_HOLD_COLOR,
        group="unstarted",
        sequence=sequence,
        project_id=project_id,
        workspace_id=workspace_id,
        description="Paused because something more urgent came up. Time here is not counted as delay.",
    )


class IssueHoldEndpoint(BaseAPIView):
    """Put a work item on hold (optionally for another work item), or resume it."""

    permission_classes = [ProjectBasePermission]

    def _apply(self, request, issue, payload):
        current_instance = json.dumps(
            {"state_id": str(issue.state_id) if issue.state_id else None, "held_for_id": issue.held_for_id},
            cls=DjangoJSONEncoder,
        )
        serializer = IssueCreateSerializer(
            issue,
            data=payload,
            partial=True,
            context={"project_id": issue.project_id, "workspace_id": issue.workspace_id},
        )
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        serializer.save()
        issue_activity.delay(
            type="issue.activity.updated",
            requested_data=json.dumps(payload, cls=DjangoJSONEncoder),
            actor_id=str(request.user.id),
            issue_id=str(issue.id),
            project_id=str(issue.project_id),
            current_instance=current_instance,
            epoch=int(timezone.now().timestamp()),
            notification=True,
            origin=base_host(request=request, is_app=True),
        )
        issue.refresh_from_db()
        return Response(
            {"id": issue.id, "state_id": issue.state_id, "held_for_id": issue.held_for_id},
            status=status.HTTP_200_OK,
        )

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER])
    def post(self, request, slug, project_id, issue_id):
        issue = Issue.issue_objects.filter(workspace__slug=slug, project_id=project_id, pk=issue_id).first()
        if issue is None:
            return Response({"error": "Work item not found"}, status=status.HTTP_404_NOT_FOUND)
        hold = ensure_hold_state(project_id, issue.workspace_id)
        payload = {"state_id": str(hold.id), "held_for_id": request.data.get("held_for_id") or None}
        return self._apply(request, issue, payload)

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER])
    def delete(self, request, slug, project_id, issue_id):
        issue = Issue.issue_objects.filter(workspace__slug=slug, project_id=project_id, pk=issue_id).first()
        if issue is None:
            return Response({"error": "Work item not found"}, status=status.HTTP_404_NOT_FOUND)
        hold_ids = set(
            State.objects.filter(project_id=project_id, name__iexact=ON_HOLD_STATE_NAME).values_list("id", flat=True)
        )
        if issue.state_id not in hold_ids:
            return Response({"error": "Work item is not on hold"}, status=status.HTTP_400_BAD_REQUEST)
        # go back to where it was before the hold, else the first started state
        previous = (
            IssueActivity.objects.filter(issue_id=issue.id, field="state", new_identifier__in=hold_ids)
            .order_by("-created_at")
            .values_list("old_identifier", flat=True)
            .first()
        )
        target = State.objects.filter(project_id=project_id, pk=previous).exclude(pk__in=hold_ids).first()
        if target is None:
            target = (
                State.objects.filter(project_id=project_id, group="started")
                .exclude(pk__in=hold_ids)
                .order_by("sequence")
                .first()
                or State.objects.filter(project_id=project_id, group="unstarted")
                .exclude(pk__in=hold_ids)
                .order_by("sequence")
                .first()
            )
        if target is None:
            return Response({"error": "No state to resume to"}, status=status.HTTP_400_BAD_REQUEST)
        return self._apply(request, issue, {"state_id": str(target.id)})
