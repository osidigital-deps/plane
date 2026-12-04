# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for the work item reviewer (fork feature, mirrors the lead)."""

import json
from unittest.mock import patch

import pytest
from rest_framework import status

from plane.db.models import (
    Issue,
    IssueSubscriber,
    Project,
    ProjectMember,
    State,
    User,
    WorkspaceMember,
)


@pytest.fixture
def project(db, workspace, create_user):
    project = Project.objects.create(name="Reviews", identifier="REV", workspace=workspace)
    ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=20, is_active=True)
    return project


@pytest.fixture
def teammate(db, workspace, project):
    user = User.objects.create_user(email="reviewer@example.com", username="reviewer", first_name="Rae")
    WorkspaceMember.objects.create(workspace=workspace, member=user, role=15)
    ProjectMember.objects.create(workspace=workspace, project=project, member=user, role=15, is_active=True)
    return user


@pytest.fixture
def states(project, workspace):
    def make(name, group):
        return State.objects.create(name=name, project=project, workspace=workspace, group=group)

    return {"todo": make("Todo", "unstarted"), "done": make("Done", "completed")}


def _issue_url(slug, project_id, issue_id=None):
    base = f"/api/workspaces/{slug}/projects/{project_id}/issues/"
    return f"{base}{issue_id}/" if issue_id else base


def _issue(project, state, name="a", **extra):
    return Issue.objects.create(name=name, project=project, workspace=project.workspace, state=state, **extra)


def _patch_and_log(session_client, workspace, project, issue, payload):
    """PATCH the work item and replay the activity the view queued, returning the activities it logs."""
    from plane.bgtasks.issue_activities_task import update_issue_activity

    with patch("plane.app.views.issue.base.issue_activity.delay") as queued:
        response = session_client.patch(_issue_url(workspace.slug, project.id, issue.id), payload, format="json")
    assert response.status_code == status.HTTP_204_NO_CONTENT, response.content
    kwargs = queued.call_args.kwargs
    activities = []
    update_issue_activity(
        kwargs["requested_data"],
        kwargs["current_instance"],
        issue.id,
        project.id,
        workspace.id,
        kwargs["actor_id"],
        activities,
        kwargs["epoch"],
    )
    return activities


@pytest.mark.contract
class TestReviewer:
    @pytest.mark.django_db
    def test_set_and_clear_via_patch(self, session_client, workspace, project, states, teammate):
        issue = _issue(project, states["todo"])

        activities = _patch_and_log(session_client, workspace, project, issue, {"reviewer_id": str(teammate.id)})
        issue.refresh_from_db()
        assert issue.reviewer_id == teammate.id
        detail = session_client.get(_issue_url(workspace.slug, project.id, issue.id)).json()
        assert str(detail["reviewer_id"]) == str(teammate.id)
        assert [(a.field, a.comment, a.new_value) for a in activities] == [
            ("reviewer", "set the reviewer to", teammate.display_name)
        ]
        assert activities[0].new_identifier == teammate.id
        # the reviewer follows the work item
        assert IssueSubscriber.objects.filter(issue=issue, subscriber=teammate).exists()

        activities = _patch_and_log(session_client, workspace, project, issue, {"reviewer_id": None})
        issue.refresh_from_db()
        assert issue.reviewer_id is None
        assert [(a.field, a.comment, a.old_value, a.new_value) for a in activities] == [
            ("reviewer", "removed the reviewer", teammate.display_name, "")
        ]

    @pytest.mark.django_db
    def test_reviewer_must_be_an_active_project_member(self, session_client, workspace, project, states):
        outsider = User.objects.create_user(email="out@example.com", username="out")
        guest = User.objects.create_user(email="guest@example.com", username="guest")
        WorkspaceMember.objects.create(workspace=workspace, member=guest, role=5)
        ProjectMember.objects.create(workspace=workspace, project=project, member=guest, role=5, is_active=True)
        issue = _issue(project, states["todo"])
        url = _issue_url(workspace.slug, project.id, issue.id)

        for person in (outsider, guest):
            response = session_client.patch(url, {"reviewer_id": str(person.id)}, format="json")
            assert response.status_code == status.HTTP_400_BAD_REQUEST
        issue.refresh_from_db()
        assert issue.reviewer_id is None

    @pytest.mark.django_db
    def test_create_with_reviewer(self, session_client, workspace, project, states, teammate):
        response = session_client.post(
            _issue_url(workspace.slug, project.id),
            {"name": "new", "state_id": str(states["todo"].id), "reviewer_id": str(teammate.id)},
            format="json",
        )
        assert response.status_code == status.HTTP_201_CREATED, response.content
        assert str(response.json()["reviewer_id"]) == str(teammate.id)
        assert Issue.objects.get(pk=response.json()["id"]).reviewer_id == teammate.id

    @pytest.mark.django_db
    def test_filter_by_reviewer(self, session_client, workspace, project, states, teammate):
        _issue(project, states["todo"], name="a", reviewer=teammate)
        _issue(project, states["todo"], name="b")

        listed = session_client.get(
            _issue_url(workspace.slug, project.id) + f"?filters=%7B%22reviewer_id%22%3A%22{teammate.id}%22%7D"
        ).json()
        assert [row["name"] for row in listed["results"]] == ["a"]
        assert str(listed["results"][0]["reviewer_id"]) == str(teammate.id)

        listed = session_client.get(
            _issue_url(workspace.slug, project.id) + f"?filters=%7B%22reviewer_id__in%22%3A%22{teammate.id}%22%7D"
        ).json()
        assert [row["name"] for row in listed["results"]] == ["a"]

    @pytest.mark.django_db
    def test_legacy_filter_key_converts(self, teammate):
        from plane.utils.filters import LegacyToRichFiltersConverter

        rich = LegacyToRichFiltersConverter().convert({"reviewer": [str(teammate.id)]})
        assert "reviewer_id" in json.dumps(rich)
        assert str(teammate.id) in json.dumps(rich)

    @pytest.mark.django_db
    def test_group_by_reviewer(self, session_client, workspace, project, states, teammate):
        _issue(project, states["todo"], name="a", reviewer=teammate)
        _issue(project, states["todo"], name="b")
        body = session_client.get(_issue_url(workspace.slug, project.id) + "?group_by=reviewer_id").json()
        groups = body["results"]
        assert groups[str(teammate.id)]["total_results"] == 1
        assert groups["None"]["total_results"] == 1

    @pytest.mark.django_db
    def test_order_by_reviewer(self, session_client, workspace, project, states, teammate, create_user):
        create_user.first_name = "Zed"
        create_user.save()
        _issue(project, states["todo"], name="by zed", reviewer=create_user)
        _issue(project, states["todo"], name="by rae", reviewer=teammate)
        body = session_client.get(_issue_url(workspace.slug, project.id) + "?order_by=reviewer__first_name").json()
        assert [row["name"] for row in body["results"]][:2] == ["by rae", "by zed"]

    @pytest.mark.django_db
    def test_workspace_views_return_reviewer(self, session_client, workspace, project, states, teammate):
        _issue(project, states["todo"], name="a", reviewer=teammate)
        body = session_client.get(f"/api/workspaces/{workspace.slug}/issues/").json()
        rows = {row["name"]: row for row in body["results"]}
        assert str(rows["a"]["reviewer_id"]) == str(teammate.id)

    @pytest.mark.django_db
    def test_public_api_checks_reviewer(self, api_key_client, workspace, project, states, teammate):
        outsider = User.objects.create_user(email="api-out@example.com", username="api-out")
        issue = _issue(project, states["todo"])
        url = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/issues/{issue.id}/"

        assert api_key_client.patch(url, {"reviewer": str(outsider.id)}, format="json").status_code == 400
        response = api_key_client.patch(url, {"reviewer": str(teammate.id)}, format="json")
        assert response.status_code == 200, response.content
        issue.refresh_from_db()
        assert issue.reviewer_id == teammate.id

    @pytest.mark.django_db
    def test_export_has_reviewer_column(self, project, states, teammate):
        from plane.utils.exporters.schemas.issue import IssueExportSchema

        teammate.first_name, teammate.last_name = "Rae", "View"
        teammate.save()
        schema = IssueExportSchema()
        assert schema.prepare_reviewer(_issue(project, states["todo"], reviewer=teammate)) == "Rae View"
        assert schema.prepare_reviewer(_issue(project, states["todo"], name="b")) == ""
        assert IssueExportSchema._declared_fields["reviewer"].label == "Reviewer"

    @pytest.mark.django_db
    def test_deleting_the_user_clears_the_reviewer(self, project, states, teammate):
        issue = _issue(project, states["todo"], reviewer=teammate)
        teammate.delete()
        issue.refresh_from_db()
        assert issue.reviewer_id is None
