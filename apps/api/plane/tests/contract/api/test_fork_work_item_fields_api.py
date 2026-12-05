# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests: the fork's work item fields over the public API (API key), as the Plane MCP server uses them.

Covers lead, reviewer, hold (held_for) and actual end date on work items, work item types, and custom
properties with their per-work-item values.
"""

import pytest
from rest_framework import status
from rest_framework.test import APIClient

from plane.db.models import (
    APIToken,
    CustomProperty,
    CustomPropertyOption,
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
    project = Project.objects.create(name="Fork Fields", identifier="FF", workspace=workspace)
    ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=20, is_active=True)
    return project


@pytest.fixture
def state(db, workspace, project):
    return State.objects.create(name="Todo", project=project, workspace=workspace, group="unstarted")


@pytest.fixture
def issue(db, workspace, project, state):
    return Issue.objects.create(name="Build it", project=project, workspace=workspace, state=state)


def _client_for(workspace, project, email, role):
    """An API-key client for a second user with the given project role (5 guest, 15 member, 20 admin)."""
    user = User.objects.create(email=email, username=email.split("@")[0], first_name=email.split("@")[0])
    WorkspaceMember.objects.create(workspace=workspace, member=user, role=role)
    if project is not None:
        ProjectMember.objects.create(workspace=workspace, project=project, member=user, role=role, is_active=True)
    token = APIToken.objects.create(user=user, label=f"{email} token", token=f"token-{email}")
    client = APIClient()
    client.credentials(HTTP_X_API_KEY=token.token)
    return user, client


def _work_item(slug, project_id, issue_id):
    return f"/api/v1/workspaces/{slug}/projects/{project_id}/work-items/{issue_id}/"


def _values(slug, project_id, issue_id):
    return f"/api/v1/workspaces/{slug}/projects/{project_id}/work-items/{issue_id}/custom-property-values/"


@pytest.mark.contract
class TestWorkItemForkFields:
    @pytest.mark.django_db
    def test_lead_reviewer_hold_and_actual_end_date_round_trip(self, api_key_client, workspace, project, state, issue):
        member, _ = _client_for(workspace, project, "reviewer@plane.so", 15)
        blocker = Issue.objects.create(name="Blocker", project=project, workspace=workspace, state=state)
        url = _work_item(workspace.slug, project.id, issue.id)

        response = api_key_client.patch(
            url,
            {
                "lead": str(issue.created_by_id or member.id),
                "reviewer": str(member.id),
                "held_for": str(blocker.id),
                "actual_end_date": "2026-12-05",
            },
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK, response.content

        body = api_key_client.get(url).json()
        assert body["reviewer"] == str(member.id)
        assert body["held_for"] == str(blocker.id)
        assert body["actual_end_date"] == "2026-12-05"

    @pytest.mark.django_db
    def test_lead_must_be_a_project_member(self, api_key_client, workspace, project, issue):
        outsider, _ = _client_for(workspace, None, "outsider@plane.so", 15)
        response = api_key_client.patch(
            _work_item(workspace.slug, project.id, issue.id), {"lead": str(outsider.id)}, format="json"
        )
        assert response.status_code == status.HTTP_400_BAD_REQUEST

    @pytest.mark.django_db
    def test_fields_can_be_cleared(self, api_key_client, workspace, project, issue, create_user):
        url = _work_item(workspace.slug, project.id, issue.id)
        api_key_client.patch(url, {"lead": str(create_user.id), "actual_end_date": "2026-12-01"}, format="json")
        response = api_key_client.patch(url, {"lead": None, "actual_end_date": None}, format="json")
        assert response.status_code == status.HTTP_200_OK
        body = api_key_client.get(url).json()
        assert body["lead"] is None and body["actual_end_date"] is None


@pytest.mark.contract
class TestWorkItemTypesApi:
    @pytest.mark.django_db
    def test_lists_the_project_types(self, api_key_client, workspace, project):
        bug = IssueType.objects.create(workspace=workspace, name="Bug")
        ProjectIssueType.objects.create(project=project, issue_type=bug, workspace=workspace)
        other = IssueType.objects.create(workspace=workspace, name="Not here")

        url = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/work-item-types/"
        response = api_key_client.get(url)
        assert response.status_code == status.HTTP_200_OK
        names = [t["name"] for t in response.json()]
        assert "Bug" in names and other.name not in names

        detail = api_key_client.get(f"{url}{bug.id}/")
        assert detail.status_code == status.HTTP_200_OK and detail.json()["name"] == "Bug"
        assert api_key_client.get(f"{url}{other.id}/").status_code == status.HTTP_404_NOT_FOUND


@pytest.mark.contract
class TestCustomPropertiesApi:
    @pytest.fixture
    def props(self, workspace, project):
        text = CustomProperty.objects.create(workspace=workspace, project=project, name="Env", property_type="text")
        number = CustomProperty.objects.create(
            workspace=workspace, project=project, name="Score", property_type="number"
        )
        area = CustomProperty.objects.create(workspace=workspace, project=project, name="Area", property_type="select")
        ui = CustomPropertyOption.objects.create(custom_property=area, name="UI")
        api = CustomPropertyOption.objects.create(custom_property=area, name="API")
        CustomProperty.objects.create(
            workspace=workspace, project=project, name="Old", property_type="text", is_active=False
        )
        return {"text": text, "number": number, "area": area, "ui": ui, "api": api}

    @pytest.mark.django_db
    def test_lists_active_properties_with_options(self, api_key_client, workspace, project, props):
        url = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/custom-properties/"
        body = api_key_client.get(url).json()
        assert [p["name"] for p in body] == ["Env", "Score", "Area"]
        area = next(p for p in body if p["name"] == "Area")
        assert {o["name"] for o in area["options"]} == {"UI", "API"}
        everything = api_key_client.get(url, {"include_inactive": "true"}).json()
        assert "Old" in [p["name"] for p in everything]

    @pytest.mark.django_db
    def test_set_read_and_clear_values(self, api_key_client, workspace, project, issue, props):
        url = _values(workspace.slug, project.id, issue.id)
        response = api_key_client.patch(
            url,
            {
                "values": {
                    str(props["text"].id): "staging",
                    str(props["number"].id): 7.5,
                    str(props["area"].id): str(props["api"].id),
                }
            },
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK, response.content
        values = api_key_client.get(url).json()["values"]
        assert values[str(props["text"].id)] == "staging"
        assert values[str(props["number"].id)] == 7.5
        assert values[str(props["area"].id)] == str(props["api"].id)

        cleared = api_key_client.patch(url, {"values": {str(props["text"].id): None}}, format="json").json()
        assert cleared["values"][str(props["text"].id)] is None
        assert cleared["values"][str(props["number"].id)] == 7.5  # untouched

    @pytest.mark.django_db
    def test_invalid_values_are_rejected_and_nothing_is_written(self, api_key_client, workspace, project, issue, props):
        url = _values(workspace.slug, project.id, issue.id)
        response = api_key_client.patch(
            url,
            {"values": {str(props["text"].id): "ok", str(props["area"].id): "00000000-0000-0000-0000-000000000000"}},
            format="json",
        )
        assert response.status_code == status.HTTP_400_BAD_REQUEST
        assert str(props["area"].id) in response.json()
        assert api_key_client.get(url).json()["values"][str(props["text"].id)] is None

        unknown = api_key_client.patch(url, {"values": {"not-a-property": "x"}}, format="json")
        assert unknown.status_code == status.HTTP_400_BAD_REQUEST
        assert api_key_client.patch(url, {"values": "nope"}, format="json").status_code == 400

    @pytest.mark.django_db
    def test_guest_can_read_but_not_write(self, workspace, project, issue, props):
        _, guest = _client_for(workspace, project, "guest@plane.so", 5)
        url = _values(workspace.slug, project.id, issue.id)
        assert guest.get(url).status_code == status.HTTP_200_OK
        response = guest.patch(url, {"values": {str(props["text"].id): "x"}}, format="json")
        assert response.status_code == status.HTTP_403_FORBIDDEN

    @pytest.mark.django_db
    def test_non_member_is_refused(self, workspace, project, issue, props):
        _, outsider = _client_for(workspace, None, "nobody@plane.so", 15)
        assert outsider.get(_values(workspace.slug, project.id, issue.id)).status_code == status.HTTP_403_FORBIDDEN
        url = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/custom-properties/"
        assert outsider.get(url).status_code == status.HTTP_403_FORBIDDEN
