# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests: team workload, team metrics and DORA metrics over the public API (API key), read-only."""

import pytest
from rest_framework.test import APIClient

from plane.db.models import APIToken, Issue, IssueAssignee, Project, ProjectMember, State, User, WorkspaceMember


@pytest.fixture
def project(db, workspace, create_user):
    project = Project.objects.create(name="Metrics", identifier="MET", workspace=workspace)
    ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=20, is_active=True)
    state = State.objects.create(name="Todo", project=project, workspace=workspace, group="unstarted")
    issue = Issue.objects.create(name="Open work", project=project, workspace=workspace, state=state)
    IssueAssignee.objects.create(issue=issue, assignee=create_user, project=project, workspace=workspace)
    return project


def _key_client(workspace, project, email, role):
    user = User.objects.create_user(email=email, username=email.split("@")[0])
    WorkspaceMember.objects.create(workspace=workspace, member=user, role=role)
    if project is not None:
        ProjectMember.objects.create(workspace=workspace, project=project, member=user, role=role, is_active=True)
    token = APIToken.objects.create(user=user, label=email, token=f"token-{email}")
    client = APIClient()
    client.credentials(HTTP_X_API_KEY=token.token)
    return client


@pytest.mark.contract
class TestMetricsOverApiKey:
    @pytest.mark.django_db
    def test_workload_lists_projects_and_people(self, api_key_client, workspace, project):
        response = api_key_client.get(f"/api/v1/workspaces/{workspace.slug}/workload/")
        assert response.status_code == 200, response.content
        body = response.json()
        assert str(project.id) in [p["id"] for p in body["projects"]]

    @pytest.mark.django_db
    def test_workload_is_not_for_workspace_guests(self, workspace, project):
        guest = _key_client(workspace, None, "wguest@plane.so", 5)
        assert guest.get(f"/api/v1/workspaces/{workspace.slug}/workload/").status_code == 403

    @pytest.mark.django_db
    @pytest.mark.parametrize("kind", ["team-metrics", "dora-metrics"])
    def test_project_metrics(self, api_key_client, workspace, project, kind):
        url = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/{kind}/"
        response = api_key_client.get(url, {"days": 7})
        assert response.status_code == 200, response.content
        assert response.json()["days"] == 7
        assert api_key_client.get(url, {"days": 5}).json()["days"] == 30  # unsupported window falls back

    @pytest.mark.django_db
    @pytest.mark.parametrize("kind", ["team-metrics", "dora-metrics"])
    def test_project_metrics_need_project_membership(self, workspace, project, kind):
        outsider = _key_client(workspace, None, f"out-{kind}@plane.so", 15)
        url = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/{kind}/"
        assert outsider.get(url).status_code == 403
