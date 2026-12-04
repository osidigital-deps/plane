# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for leads, holds and team metrics (fork feature)."""

from datetime import timedelta
from unittest.mock import patch

import pytest
from django.utils import timezone
from rest_framework import status

from plane.db.models import (
    Issue,
    IssueActivity,
    IssueAssignee,
    Project,
    ProjectMember,
    State,
    User,
    WorkspaceMember,
)


@pytest.fixture
def project(db, workspace, create_user):
    project = Project.objects.create(name="Leads", identifier="LED", workspace=workspace)
    ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=20, is_active=True)
    return project


@pytest.fixture
def teammate(db, workspace, project):
    user = User.objects.create_user(email="dev@example.com", username="dev")
    WorkspaceMember.objects.create(workspace=workspace, member=user, role=15)
    ProjectMember.objects.create(workspace=workspace, project=project, member=user, role=15, is_active=True)
    return user


@pytest.fixture
def states(project, workspace):
    def make(name, group):
        return State.objects.create(name=name, project=project, workspace=workspace, group=group)

    return {
        "todo": make("Todo", "unstarted"),
        "doing": make("In Progress", "started"),
        "done": make("Done", "completed"),
    }


def _issue_url(slug, project_id, issue_id=None, suffix=""):
    base = f"/api/workspaces/{slug}/projects/{project_id}/issues/"
    return f"{base}{issue_id}/{suffix}" if issue_id else base


def _metrics(client, slug, project_id, **params):
    query = "&".join(f"{k}={v}" for k, v in params.items())
    return client.get(f"/api/workspaces/{slug}/projects/{project_id}/team-metrics/?{query}").json()


def _move(issue, old, new, when):
    activity = IssueActivity.objects.create(
        issue=issue,
        project=issue.project,
        workspace=issue.workspace,
        field="state",
        verb="updated",
        old_identifier=old.id if old else None,
        new_identifier=new.id,
        new_value=new.name,
    )
    IssueActivity.objects.filter(pk=activity.pk).update(created_at=when)


@pytest.mark.contract
class TestLead:
    @pytest.mark.django_db
    def test_set_lead_and_filter_by_it(self, session_client, workspace, project, states, teammate):
        a = Issue.objects.create(name="a", project=project, workspace=workspace, state=states["todo"])
        Issue.objects.create(name="b", project=project, workspace=workspace, state=states["todo"])

        response = session_client.patch(
            _issue_url(workspace.slug, project.id, a.id), {"lead_id": str(teammate.id)}, format="json"
        )
        assert response.status_code == status.HTTP_204_NO_CONTENT
        a.refresh_from_db()
        assert a.lead_id == teammate.id

        detail = session_client.get(_issue_url(workspace.slug, project.id, a.id)).json()
        assert str(detail["lead_id"]) == str(teammate.id)

        listed = session_client.get(
            _issue_url(workspace.slug, project.id) + f"?filters=%7B%22lead_id%22%3A%22{teammate.id}%22%7D"
        ).json()
        names = [row["name"] for row in listed["results"]] if isinstance(listed, dict) else []
        assert names == ["a"]

    @pytest.mark.django_db
    def test_lead_must_be_a_project_member(self, session_client, workspace, project, states):
        outsider = User.objects.create_user(email="out@example.com", username="out")
        issue = Issue.objects.create(name="a", project=project, workspace=workspace, state=states["todo"])
        response = session_client.patch(
            _issue_url(workspace.slug, project.id, issue.id), {"lead_id": str(outsider.id)}, format="json"
        )
        assert response.status_code == status.HTTP_400_BAD_REQUEST

    @pytest.mark.django_db
    def test_group_by_lead(self, session_client, workspace, project, states, teammate, create_user):
        Issue.objects.create(name="a", project=project, workspace=workspace, state=states["todo"], lead=teammate)
        Issue.objects.create(name="b", project=project, workspace=workspace, state=states["todo"])
        body = session_client.get(_issue_url(workspace.slug, project.id) + "?group_by=lead_id").json()
        groups = body["results"]
        assert groups[str(teammate.id)]["total_results"] == 1
        assert groups["None"]["total_results"] == 1


@pytest.mark.contract
class TestHold:
    @pytest.mark.django_db
    def test_hold_creates_state_links_reason_and_resume_goes_back(self, session_client, workspace, project, states):
        urgent = Issue.objects.create(name="urgent", project=project, workspace=workspace, state=states["doing"])
        issue = Issue.objects.create(name="a", project=project, workspace=workspace, state=states["doing"])
        _move(issue, states["todo"], states["doing"], timezone.now() - timedelta(days=1))

        with patch("plane.app.views.issue.team_metrics.issue_activity"):
            held = session_client.post(
                _issue_url(workspace.slug, project.id, issue.id, "hold/"),
                {"held_for_id": str(urgent.id)},
                format="json",
            )
        assert held.status_code == status.HTTP_200_OK
        hold_state = State.objects.get(project=project, name="On hold")
        issue.refresh_from_db()
        assert issue.state_id == hold_state.id
        assert issue.held_for_id == urgent.id

        # the activity task records the move; emulate it so resume can find the previous state
        _move(issue, states["doing"], hold_state, timezone.now())
        with patch("plane.app.views.issue.team_metrics.issue_activity"):
            resumed = session_client.delete(_issue_url(workspace.slug, project.id, issue.id, "hold/"))
        assert resumed.status_code == status.HTTP_200_OK
        issue.refresh_from_db()
        assert issue.state_id == states["doing"].id
        assert issue.held_for_id is None

    @pytest.mark.django_db
    def test_cannot_hold_for_itself_or_resume_when_not_held(self, session_client, workspace, project, states):
        issue = Issue.objects.create(name="a", project=project, workspace=workspace, state=states["doing"])
        with patch("plane.app.views.issue.team_metrics.issue_activity"):
            self_hold = session_client.post(
                _issue_url(workspace.slug, project.id, issue.id, "hold/"), {"held_for_id": str(issue.id)}, format="json"
            )
            not_held = session_client.delete(_issue_url(workspace.slug, project.id, issue.id, "hold/"))
        assert self_hold.status_code == status.HTTP_400_BAD_REQUEST
        assert not_held.status_code == status.HTTP_400_BAD_REQUEST


@pytest.mark.contract
class TestTeamMetrics:
    @pytest.mark.django_db
    def test_delay_reprioritized_and_parallel(self, session_client, workspace, project, states, teammate, create_user):
        now = timezone.now()
        hold = State.objects.create(name="On hold", project=project, workspace=workspace, group="unstarted")
        today = now.date()

        # 1) pushed aside for 4 days, finished 2 days after the due date: re-prioritized, not delayed
        pushed = Issue.objects.create(
            name="pushed",
            project=project,
            workspace=workspace,
            state=states["done"],
            lead=create_user,
            target_date=today - timedelta(days=3),
        )
        Issue.objects.filter(pk=pushed.pk).update(
            created_at=now - timedelta(days=12), completed_at=now - timedelta(days=1)
        )
        _move(pushed, states["todo"], states["doing"], now - timedelta(days=10))
        _move(pushed, states["doing"], hold, now - timedelta(days=8))
        _move(pushed, hold, states["doing"], now - timedelta(days=4))
        _move(pushed, states["doing"], states["done"], now - timedelta(days=1))

        # 2) the urgent one, in progress at the same time as #1 for the same person
        urgent = Issue.objects.create(
            name="urgent", project=project, workspace=workspace, state=states["doing"], lead=create_user
        )
        Issue.objects.filter(pk=urgent.pk).update(created_at=now - timedelta(days=9))
        _move(urgent, states["todo"], states["doing"], now - timedelta(days=9))

        # 3) simply late and still open
        late = Issue.objects.create(
            name="late",
            project=project,
            workspace=workspace,
            state=states["doing"],
            lead=teammate,
            target_date=today - timedelta(days=2),
        )
        Issue.objects.filter(pk=late.pk).update(created_at=now - timedelta(days=6))

        for issue in (pushed, urgent):
            IssueAssignee.objects.create(issue=issue, assignee=teammate, project=project, workspace=workspace)
        IssueActivity.objects.create(
            issue=pushed,
            project=project,
            workspace=workspace,
            field="held_for",
            verb="updated",
            new_identifier=urgent.id,
        )
        IssueActivity.objects.filter(issue=pushed, field="held_for").update(created_at=now - timedelta(days=8))

        body = _metrics(session_client, workspace.slug, project.id, days=30)
        totals = body["totals"]
        assert totals["incoming"] == 3
        assert totals["completed"] == 1
        assert (totals["due"], totals["delayed"], totals["reprioritized"], totals["on_time"]) == (2, 1, 1, 0)
        assert totals["holds"] == 1
        assert totals["held_days"] == pytest.approx(4, abs=0.1)

        person = next(row for row in body["people"] if row["assignee_id"] == str(teammate.id))
        assert person["peak_parallel"] == 2

        leads = {row["lead_id"]: row for row in body["leads"]}
        assert leads[str(create_user.id)]["reprioritized"] == 1
        assert leads[str(teammate.id)]["delayed"] == 1

        assert body["holds"][0]["held_for"]["name"] == "urgent"
        assert body["holds"][0]["identifier"] == f"LED-{pushed.sequence_id}"

        only_teammate = _metrics(session_client, workspace.slug, project.id, days=30, lead_id=teammate.id)
        assert only_teammate["totals"]["incoming"] == 1


@pytest.mark.contract
class TestLeadEverywhere:
    """Places beyond the project board that must carry the lead too."""

    @pytest.mark.django_db
    def test_setting_a_lead_subscribes_them(self, workspace, project, states, teammate, create_user):
        from plane.bgtasks.issue_activities_task import track_lead
        from plane.db.models import IssueSubscriber

        issue = Issue.objects.create(name="a", project=project, workspace=workspace, state=states["todo"])
        activities = []
        track_lead(
            {"lead_id": str(teammate.id)},
            {"lead_id": None},
            issue.id,
            project.id,
            workspace.id,
            create_user.id,
            activities,
            None,
        )
        assert IssueSubscriber.objects.filter(issue=issue, subscriber=teammate).count() == 1
        assert activities and activities[0].field == "lead"
        # setting the same lead again does not duplicate the subscription
        track_lead(
            {"lead_id": str(teammate.id)},
            {"lead_id": None},
            issue.id,
            project.id,
            workspace.id,
            create_user.id,
            [],
            None,
        )
        assert IssueSubscriber.objects.filter(issue=issue, subscriber=teammate).count() == 1

    @pytest.mark.django_db
    def test_workspace_views_return_lead(self, session_client, workspace, project, states, teammate):
        held = Issue.objects.create(name="urgent", project=project, workspace=workspace, state=states["doing"])
        Issue.objects.create(
            name="a", project=project, workspace=workspace, state=states["todo"], lead=teammate, held_for=held
        )
        body = session_client.get(f"/api/workspaces/{workspace.slug}/issues/").json()
        rows = {row["name"]: row for row in body["results"]}
        assert str(rows["a"]["lead_id"]) == str(teammate.id)
        assert str(rows["a"]["held_for_id"]) == str(held.id)
        assert "type_id" in rows["a"]

    @pytest.mark.django_db
    def test_public_api_checks_lead_and_held_for(self, api_key_client, workspace, project, states, teammate):
        outsider = User.objects.create_user(email="api-out@example.com", username="api-out")
        issue = Issue.objects.create(name="a", project=project, workspace=workspace, state=states["todo"])
        url = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/issues/{issue.id}/"

        assert api_key_client.patch(url, {"lead": str(outsider.id)}, format="json").status_code == 400
        assert api_key_client.patch(url, {"held_for": str(issue.id)}, format="json").status_code == 400

        response = api_key_client.patch(url, {"lead": str(teammate.id)}, format="json")
        assert response.status_code == 200, response.content
        issue.refresh_from_db()
        assert issue.lead_id == teammate.id

    @pytest.mark.django_db
    def test_export_has_lead_and_held_for_columns(self, workspace, project, states, teammate):
        from plane.utils.exporters.schemas.issue import IssueExportSchema

        teammate.first_name, teammate.last_name = "Dee", "Vee"
        teammate.save()
        held = Issue.objects.create(name="urgent", project=project, workspace=workspace, state=states["doing"])
        issue = Issue.objects.create(
            name="a", project=project, workspace=workspace, state=states["todo"], lead=teammate, held_for=held
        )
        schema = IssueExportSchema()
        assert schema.prepare_lead(issue) == "Dee Vee"
        assert schema.prepare_held_for(issue) == f"LED-{held.sequence_id}"
        blank = Issue.objects.create(name="b", project=project, workspace=workspace, state=states["todo"])
        assert schema.prepare_lead(blank) == ""
        assert schema.prepare_held_for(blank) == ""
