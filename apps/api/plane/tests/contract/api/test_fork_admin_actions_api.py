# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests: project admin and work item actions over the public API (API key), as the Plane MCP uses them.

Custom property and work item type admin, hold and resume, and moving a work item to another project.
"""

import pytest
from rest_framework.test import APIClient

from plane.db.models import (
    APIToken,
    CustomProperty,
    Issue,
    IssueType,
    Project,
    ProjectIssueType,
    ProjectMember,
    State,
    User,
    WorkspaceMember,
)


@pytest.fixture
def project(db, workspace, create_user):
    project = Project.objects.create(name="Admin", identifier="ADM", workspace=workspace)
    ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=20, is_active=True)
    return project


@pytest.fixture
def issue(db, workspace, project):
    started = State.objects.create(name="Doing", project=project, workspace=workspace, group="started")
    return Issue.objects.create(name="Thing", project=project, workspace=workspace, state=started)


def _member_client(workspace, project, email="member@plane.so"):
    user = User.objects.create_user(email=email, username=email.split("@")[0])
    WorkspaceMember.objects.create(workspace=workspace, member=user, role=15)
    ProjectMember.objects.create(workspace=workspace, project=project, member=user, role=15, is_active=True)
    token = APIToken.objects.create(user=user, label=email, token=f"token-{email}")
    client = APIClient()
    client.credentials(HTTP_X_API_KEY=token.token)
    return client


def _base(workspace, project):
    return f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}"


@pytest.mark.contract
class TestCustomPropertyAdmin:
    @pytest.mark.django_db
    def test_admin_creates_updates_and_deletes(self, api_key_client, workspace, project):
        url = f"{_base(workspace, project)}/custom-properties/"
        created = api_key_client.post(
            url, {"name": "Area", "property_type": "select", "options": [{"name": "UI"}]}, format="json"
        )
        assert created.status_code == 201, created.content
        pk = created.json()["id"]
        assert [o["name"] for o in created.json()["options"]] == ["UI"]

        updated = api_key_client.patch(f"{url}{pk}/", {"name": "Product area"}, format="json")
        assert updated.status_code == 200, updated.content and updated.json()["name"] == "Product area"
        assert api_key_client.patch(f"{url}{pk}/", {"property_type": "text"}, format="json").status_code == 400

        assert api_key_client.delete(f"{url}{pk}/").status_code == 204
        assert not CustomProperty.objects.filter(pk=pk).exists()

    @pytest.mark.django_db
    def test_members_cannot_change_definitions(self, workspace, project):
        member = _member_client(workspace, project)
        url = f"{_base(workspace, project)}/custom-properties/"
        assert member.post(url, {"name": "X", "property_type": "text"}, format="json").status_code == 403
        prop = CustomProperty.objects.create(workspace=workspace, project=project, name="Env", property_type="text")
        assert member.patch(f"{url}{prop.id}/", {"name": "Y"}, format="json").status_code == 403
        assert member.delete(f"{url}{prop.id}/").status_code == 403


@pytest.mark.contract
class TestWorkItemTypeAdmin:
    @pytest.mark.django_db
    def test_admin_creates_updates_and_deletes(self, api_key_client, workspace, project):
        url = f"{_base(workspace, project)}/work-item-types/"
        created = api_key_client.post(url, {"name": "Bug"}, format="json")
        assert created.status_code == 201, created.content
        pk = created.json()["id"]
        assert "Bug" in [t["name"] for t in api_key_client.get(url).json()]
        assert api_key_client.patch(f"{url}{pk}/", {"name": "Defect"}, format="json").status_code == 200
        assert api_key_client.delete(f"{url}{pk}/").status_code == 204

    @pytest.mark.django_db
    def test_members_cannot(self, workspace, project):
        member = _member_client(workspace, project, "m2@plane.so")
        bug = IssueType.objects.create(workspace=workspace, name="Bug")
        ProjectIssueType.objects.create(project=project, issue_type=bug, workspace=workspace)
        url = f"{_base(workspace, project)}/work-item-types/"
        assert member.post(url, {"name": "Story"}, format="json").status_code == 403
        assert member.patch(f"{url}{bug.id}/", {"name": "Story"}, format="json").status_code == 403


@pytest.mark.contract
class TestHoldAndMove:
    @pytest.mark.django_db
    def test_hold_then_resume(self, api_key_client, workspace, project, issue):
        url = f"{_base(workspace, project)}/work-items/{issue.id}/hold/"
        held = api_key_client.post(url, {}, format="json")
        assert held.status_code == 200, held.content
        issue.refresh_from_db()
        assert issue.state.name.lower() == "on hold"

        resumed = api_key_client.delete(url)
        assert resumed.status_code == 200, resumed.content
        issue.refresh_from_db()
        assert issue.state.name == "Doing"
        assert api_key_client.delete(url).status_code == 400  # not on hold any more

    @pytest.mark.django_db
    def test_move_lists_targets_previews_and_moves(self, api_key_client, workspace, project, issue, create_user):
        other = Project.objects.create(name="Other", identifier="OTH", workspace=workspace)
        ProjectMember.objects.create(workspace=workspace, project=other, member=create_user, role=20, is_active=True)
        State.objects.create(name="Todo", project=other, workspace=workspace, group="unstarted", default=True)
        url = f"{_base(workspace, project)}/work-items/{issue.id}/move/"

        targets = api_key_client.get(url)
        assert targets.status_code == 200, targets.content
        assert str(other.id) in str(targets.json())

        preview = api_key_client.get(url, {"target_project_id": str(other.id)})
        assert preview.status_code == 200, preview.content

        moved = api_key_client.post(url, {"target_project_id": str(other.id)}, format="json")
        assert moved.status_code == 200, moved.content
        issue.refresh_from_db()
        assert issue.project_id == other.id

    @pytest.mark.django_db
    def test_move_needs_edit_rights_in_the_target(self, api_key_client, workspace, project, issue):
        foreign = Project.objects.create(name="Foreign", identifier="FOR", workspace=workspace)
        url = f"{_base(workspace, project)}/work-items/{issue.id}/move/"
        response = api_key_client.post(url, {"target_project_id": str(foreign.id)}, format="json")
        assert response.status_code == 403
