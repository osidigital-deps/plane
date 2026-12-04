# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Team workload across the workspace (fork feature): every open work item each member is doing (assigned) or
leading, in every project the viewer can see, so the web app can draw who is busy or free on each day, week or
month, tick items off and add new ones for a person. Work finished in the last year comes too, with the day it
was finished, so the web app can show what was delivered on time (green) or late (red)."""

# Python imports
from collections import defaultdict
from datetime import timedelta

# Django imports
from django.db.models import Q
from django.utils import timezone
import pytz

# Third party imports
from rest_framework import status
from rest_framework.response import Response

# Module imports
from . import BaseAPIView
from plane.app.permissions import ROLE, allow_permission
from plane.db.models import Issue, IssueAssignee, Project, ProjectMember, State, WorkspaceMember
from plane.db.models.state import ON_HOLD_STATE_NAME

ADMIN_ROLE = 20
MEMBER_ROLE = 15
CLOSED_GROUPS = ("completed", "cancelled")
# how far back finished work is sent: the month view pages back a year at a time
FINISHED_WINDOW_DAYS = 366


def finished_on(issue):
    """The day a finished work item was done: its actual end date (set when it is completed, and editable), else
    the completion time in the project's timezone. None when neither is known."""
    if issue["actual_end_date"]:
        return issue["actual_end_date"]
    if not issue["completed_at"]:
        return None
    try:
        zone = pytz.timezone(issue["project__timezone"] or "UTC")
    except pytz.UnknownTimeZoneError:
        zone = pytz.UTC
    return issue["completed_at"].astimezone(zone).date()


def visible_projects(user, slug):
    """Workspace admins see every project; everyone else the projects they are a member of."""
    projects = Project.objects.filter(workspace__slug=slug, archived_at__isnull=True)
    is_admin = WorkspaceMember.objects.filter(
        workspace__slug=slug, member=user, is_active=True, role__gte=ADMIN_ROLE
    ).exists()
    if not is_admin:
        projects = projects.filter(
            pk__in=ProjectMember.objects.filter(
                workspace__slug=slug, member=user, is_active=True, role__gte=MEMBER_ROLE
            ).values_list("project_id", flat=True)
        )
    return projects


class WorkloadEndpoint(BaseAPIView):
    """
    GET ?projects=<id,id>  -> members of the workspace and the open work items they are assigned to or lead,
    plus the work items finished in the last year with "completed_on", the day they were done (null for open
    ones). Cancelled and on-hold work items are left out: they are not taking anyone's time. Each project comes
    with the state that ticks an item off (its first "completed" state) and the people who can be given work.
    """

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER], level="WORKSPACE")
    def get(self, request, slug):
        projects = visible_projects(request.user, slug)
        wanted = [value for value in (request.query_params.get("projects") or "").split(",") if value]
        if wanted:
            projects = projects.filter(pk__in=wanted)
        project_rows = list(projects.order_by("name").values("id", "identifier", "name"))
        project_ids = [row["id"] for row in project_rows]

        since = timezone.now() - timedelta(days=FINISHED_WINDOW_DAYS)
        open_items = ~Q(state__group__in=CLOSED_GROUPS) & ~Q(state__name__iexact=ON_HOLD_STATE_NAME)
        finished_lately = Q(state__group="completed") & (
            Q(actual_end_date__gte=since.date()) | Q(actual_end_date__isnull=True, completed_at__gte=since)
        )
        issues = list(
            Issue.issue_objects.filter(project_id__in=project_ids)
            .filter(open_items | finished_lately)
            .values(
                "id",
                "name",
                "sequence_id",
                "project_id",
                "project__identifier",
                "start_date",
                "target_date",
                "priority",
                "lead_id",
                "state__name",
                "state__group",
                "state__color",
                "actual_end_date",
                "completed_at",
                "project__timezone",
            )
        )
        assignees = defaultdict(list)
        for issue_id, member_id in IssueAssignee.objects.filter(
            issue_id__in=[issue["id"] for issue in issues], assignee__is_active=True
        ).values_list("issue_id", "assignee_id"):
            assignees[issue_id].append(str(member_id))

        items = []
        for issue in issues:
            if not assignees.get(issue["id"]) and not issue["lead_id"]:
                continue
            completed_on = finished_on(issue) if issue["state__group"] == "completed" else None
            if issue["state__group"] == "completed" and not completed_on:
                continue  # finished, but nobody knows when: nothing to place it on
            items.append(
                {
                    "id": str(issue["id"]),
                    "identifier": f"{issue['project__identifier']}-{issue['sequence_id']}",
                    "name": issue["name"],
                    "project_id": str(issue["project_id"]),
                    "start_date": issue["start_date"].isoformat() if issue["start_date"] else None,
                    "target_date": issue["target_date"].isoformat() if issue["target_date"] else None,
                    "priority": issue["priority"],
                    "lead_id": str(issue["lead_id"]) if issue["lead_id"] else None,
                    "state": {
                        "name": issue["state__name"],
                        "group": issue["state__group"],
                        "color": issue["state__color"],
                    },
                    "assignee_ids": assignees[issue["id"]],
                    "completed_on": completed_on.isoformat() if completed_on else None,
                }
            )

        members = [
            row.member
            for row in WorkspaceMember.objects.filter(
                workspace__slug=slug, is_active=True, role__gte=MEMBER_ROLE, member__is_bot=False
            ).select_related("member", "member__avatar_asset")
        ]
        done_states = {}
        for state in State.objects.filter(project_id__in=project_ids, group="completed").order_by("sequence"):
            done_states.setdefault(state.project_id, str(state.id))
        project_members = defaultdict(list)
        for project_id, member_id in ProjectMember.objects.filter(
            project_id__in=project_ids, is_active=True, role__gte=MEMBER_ROLE
        ).values_list("project_id", "member_id"):
            project_members[project_id].append(str(member_id))
        return Response(
            {
                "projects": [
                    {
                        **row,
                        "id": str(row["id"]),
                        "done_state_id": done_states.get(row["id"]),
                        "member_ids": project_members[row["id"]],
                    }
                    for row in project_rows
                ],
                "member_ids": [str(member.id) for member in members],
                # the web app's member cache can miss people who just joined (e.g. a project moved in)
                "members": [
                    {"id": str(member.id), "display_name": member.display_name, "avatar_url": member.avatar_url}
                    for member in members
                ],
                "items": items,
            },
            status=status.HTTP_200_OK,
        )


__all__ = ["WorkloadEndpoint"]
