# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for the workspace team workload (fork feature)."""

from datetime import date

import pytest
from rest_framework.test import APIClient

from plane.db.models import Issue, IssueAssignee, Project, ProjectMember, State, User, WorkspaceMember


def _project(workspace, identifier, members):
    project = Project.objects.create(name=identifier, identifier=identifier, workspace=workspace)
    for user, role in members:
        ProjectMember.objects.create(workspace=workspace, project=project, member=user, role=role, is_active=True)
    states = {
        group: State.objects.create(name=name, project=project, workspace=workspace, group=group)
        for name, group in (("Todo", "unstarted"), ("Done", "completed"), ("On hold", "started"))
    }
    return project, states


def _issue(project, state, assignees, **extra):
    issue = Issue.objects.create(name="item", project=project, workspace=project.workspace, state=state, **extra)
    for user in assignees:
        IssueAssignee.objects.create(issue=issue, assignee=user, project=project, workspace=project.workspace)
    return issue


@pytest.fixture
def member(workspace):
    user = User.objects.create_user(email="dev@example.com", username="dev")
    WorkspaceMember.objects.create(workspace=workspace, member=user, role=15)
    return user


@pytest.mark.contract
class TestWorkload:
    @pytest.mark.django_db
    def test_open_assigned_items_across_projects(self, session_client, workspace, create_user, member):
        alpha, alpha_states = _project(workspace, "ALP", [(create_user, 20), (member, 15)])
        beta, beta_states = _project(workspace, "BET", [(create_user, 20)])
        busy = _issue(
            alpha, alpha_states["unstarted"], [member], start_date=date(2026, 12, 1), target_date=date(2026, 12, 4)
        )
        other = _issue(beta, beta_states["unstarted"], [member, create_user], target_date=date(2026, 12, 10))
        _issue(alpha, alpha_states["completed"], [member])  # done: not load
        _issue(alpha, alpha_states["started"], [member])  # "On hold": not load
        _issue(alpha, alpha_states["unstarted"], [])  # nobody assigned

        body = session_client.get(f"/api/workspaces/{workspace.slug}/workload/").json()
        assert {row["identifier"] for row in body["projects"]} == {"ALP", "BET"}
        items = {item["id"]: item for item in body["items"]}
        assert set(items) == {str(busy.id), str(other.id)}
        assert items[str(busy.id)]["start_date"] == "2026-12-01" and items[str(busy.id)]["identifier"] == "ALP-1"
        assert set(items[str(other.id)]["assignee_ids"]) == {str(member.id), str(create_user.id)}
        assert {str(member.id), str(create_user.id)} <= set(body["member_ids"])

        only_beta = session_client.get(f"/api/workspaces/{workspace.slug}/workload/?projects={beta.id}").json()
        assert [item["id"] for item in only_beta["items"]] == [str(other.id)]

    @pytest.mark.django_db
    def test_members_only_see_their_projects(self, workspace, create_user, member):
        alpha, alpha_states = _project(workspace, "ALP", [(create_user, 20), (member, 15)])
        secret, secret_states = _project(workspace, "SEC", [(create_user, 20)])
        _issue(alpha, alpha_states["unstarted"], [create_user], target_date=date(2026, 12, 4))
        _issue(secret, secret_states["unstarted"], [create_user], target_date=date(2026, 12, 4))
        client = APIClient()
        client.force_authenticate(user=member)
        body = client.get(f"/api/workspaces/{workspace.slug}/workload/").json()
        assert [row["identifier"] for row in body["projects"]] == ["ALP"]
        assert len(body["items"]) == 1
