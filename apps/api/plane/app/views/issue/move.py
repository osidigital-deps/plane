# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Move a work item (and its sub-items) to another project, in this workspace or another one."""

# Third party imports
from rest_framework import status
from rest_framework.response import Response

# Module imports
from .. import BaseAPIView
from plane.app.permissions import ProjectBasePermission
from plane.db.models import Issue, IssueMoveRecord, Project, ProjectMember, WorkspaceMember
from plane.utils.issue_move import MEMBER_ROLE, execute_move, identifier, plan_move, preview


def _can_edit(user, project_id):
    return ProjectMember.objects.filter(
        project_id=project_id, member=user, is_active=True, role__gte=MEMBER_ROLE
    ).exists()


def moved_to(slug, project_identifier, sequence_id, user):
    """Where an old work item ID now lives, if it was moved and the user can see it there."""
    record = (
        IssueMoveRecord.objects.filter(
            workspace__slug=slug, project_identifier__iexact=project_identifier, sequence_id=sequence_id
        )
        .select_related("issue__project", "issue__workspace")
        .order_by("-created_at")
        .first()
    )
    if record is None or record.issue.deleted_at is not None:
        return None
    issue = record.issue
    if not ProjectMember.objects.filter(project_id=issue.project_id, member=user, is_active=True).exists():
        return None
    return {
        "workspace_slug": issue.workspace.slug,
        "project_id": str(issue.project_id),
        "project_identifier": issue.project.identifier,
        "sequence_id": issue.sequence_id,
        "issue_id": str(issue.id),
    }


class IssueMoveEndpoint(BaseAPIView):
    """
    GET                         -> projects this user can move the work item to, by workspace
    GET ?target_project_id=<id> -> preview of what the move keeps and drops
    POST {target_project_id}    -> move it
    """

    permission_classes = [ProjectBasePermission]

    def _load(self, request, slug, project_id, issue_id):
        issue = (
            Issue.objects.filter(pk=issue_id, project_id=project_id, workspace__slug=slug)
            .select_related("project", "workspace", "state", "parent__project", "type", "lead", "reviewer")
            .first()
        )
        if issue is None:
            return None, Response({"error": "Work item not found"}, status=status.HTTP_404_NOT_FOUND)
        if not _can_edit(request.user, project_id):
            return None, Response(
                {"error": "Only project admins and members can move work items"},
                status=status.HTTP_403_FORBIDDEN,
            )
        return issue, None

    def _target(self, request, issue, target_project_id):
        if not target_project_id:
            return None, Response({"error": "target_project_id is required"}, status=status.HTTP_400_BAD_REQUEST)
        target = (
            Project.objects.filter(pk=target_project_id, archived_at__isnull=True).select_related("workspace").first()
        )
        if target is None or not _can_edit(request.user, target.id):
            return None, Response(
                {"error": "You can only move work items into projects where you are an admin or member"},
                status=status.HTTP_403_FORBIDDEN,
            )
        if target.id == issue.project_id:
            return None, Response(
                {"error": "The work item is already in this project"}, status=status.HTTP_400_BAD_REQUEST
            )
        return target, None

    def get(self, request, slug, project_id, issue_id):
        issue, error = self._load(request, slug, project_id, issue_id)
        if error:
            return error

        target_project_id = request.query_params.get("target_project_id")
        if target_project_id:
            target, error = self._target(request, issue, target_project_id)
            if error:
                return error
            return Response(preview(plan_move(issue, target)), status=status.HTTP_200_OK)

        workspace_ids = WorkspaceMember.objects.filter(member=request.user, is_active=True).values_list(
            "workspace_id", flat=True
        )
        memberships = (
            ProjectMember.objects.filter(
                member=request.user,
                is_active=True,
                role__gte=MEMBER_ROLE,
                workspace_id__in=workspace_ids,
                project__archived_at__isnull=True,
                project__deleted_at__isnull=True,
            )
            .exclude(project_id=issue.project_id)
            .select_related("project", "workspace")
            .order_by("workspace__name", "project__name")
        )
        workspaces = {}
        for membership in memberships:
            ws = membership.workspace
            entry = workspaces.setdefault(
                ws.id,
                {
                    "id": str(ws.id),
                    "slug": ws.slug,
                    "name": ws.name,
                    "is_current": ws.id == issue.workspace_id,
                    "projects": [],
                },
            )
            entry["projects"].append(
                {
                    "id": str(membership.project_id),
                    "name": membership.project.name,
                    "identifier": membership.project.identifier,
                }
            )
        ordered = sorted(workspaces.values(), key=lambda w: (not w["is_current"], w["name"].lower()))
        return Response({"workspaces": ordered}, status=status.HTTP_200_OK)

    def post(self, request, slug, project_id, issue_id):
        issue, error = self._load(request, slug, project_id, issue_id)
        if error:
            return error
        target, error = self._target(request, issue, request.data.get("target_project_id"))
        if error:
            return error

        old_identifier = identifier(issue.project, issue.sequence_id)
        plan = plan_move(issue, target)
        moved = execute_move(plan, request.user)
        return Response(
            {
                "id": str(moved.id),
                "project_id": str(moved.project_id),
                "workspace_slug": moved.workspace.slug,
                "project_identifier": moved.project.identifier,
                "sequence_id": moved.sequence_id,
                "identifier": identifier(moved.project, moved.sequence_id),
                "old_identifier": old_identifier,
                "moved": len(plan.issues),
                "moved_ids": [str(i) for i in plan.ids],
            },
            status=status.HTTP_200_OK,
        )
