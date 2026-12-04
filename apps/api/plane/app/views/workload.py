# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Team workload across the workspace (fork feature): every open work item assigned to each member, in every
project the viewer can see, so the web app can draw who is busy or free on each day, week or month."""

# Python imports
from collections import defaultdict

# Third party imports
from rest_framework import status
from rest_framework.response import Response

# Module imports
from . import BaseAPIView
from plane.app.permissions import ROLE, allow_permission
from plane.db.models import Issue, IssueAssignee, Project, ProjectMember, WorkspaceMember
from plane.db.models.state import ON_HOLD_STATE_NAME

ADMIN_ROLE = 20
MEMBER_ROLE = 15
CLOSED_GROUPS = ("completed", "cancelled")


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
    GET ?projects=<id,id>  -> members of the workspace and the open work items assigned to them.
    Done, cancelled and on-hold work items are left out: they are not taking anyone's time.
    """

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER], level="WORKSPACE")
    def get(self, request, slug):
        projects = visible_projects(request.user, slug)
        wanted = [value for value in (request.query_params.get("projects") or "").split(",") if value]
        if wanted:
            projects = projects.filter(pk__in=wanted)
        project_rows = list(projects.order_by("name").values("id", "identifier", "name"))
        project_ids = [row["id"] for row in project_rows]

        issues = list(
            Issue.issue_objects.filter(project_id__in=project_ids)
            .exclude(state__group__in=CLOSED_GROUPS)
            .exclude(state__name__iexact=ON_HOLD_STATE_NAME)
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
            )
        )
        assignees = defaultdict(list)
        for issue_id, member_id in IssueAssignee.objects.filter(
            issue_id__in=[issue["id"] for issue in issues], assignee__is_active=True
        ).values_list("issue_id", "assignee_id"):
            assignees[issue_id].append(str(member_id))

        items = []
        for issue in issues:
            if not assignees.get(issue["id"]):
                continue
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
                }
            )

        members = WorkspaceMember.objects.filter(
            workspace__slug=slug, is_active=True, role__gte=MEMBER_ROLE, member__is_bot=False
        ).values_list("member_id", flat=True)
        return Response(
            {
                "projects": [{**row, "id": str(row["id"])} for row in project_rows],
                "member_ids": [str(member) for member in members],
                "items": items,
            },
            status=status.HTTP_200_OK,
        )


__all__ = ["WorkloadEndpoint"]
