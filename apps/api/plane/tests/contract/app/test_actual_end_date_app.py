# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for the actual end date of a work item (fork feature)."""

from datetime import timedelta

import pytest
from django.utils import timezone
from rest_framework import status

from plane.db.models import Issue, Project, ProjectMember, State


@pytest.fixture
def project(db, workspace, create_user):
    project = Project.objects.create(name="Ends", identifier="END", workspace=workspace)
    ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=20, is_active=True)
    return project


@pytest.fixture
def states(project, workspace):
    def make(name, group):
        return State.objects.create(name=name, project=project, workspace=workspace, group=group)

    return {
        "todo": make("Todo", "unstarted"),
        "doing": make("In Progress", "started"),
        "done": make("Done", "completed"),
        "shipped": make("Shipped", "completed"),
    }


def _url(slug, project_id, issue_id=None):
    base = f"/api/workspaces/{slug}/projects/{project_id}/issues/"
    return f"{base}{issue_id}/" if issue_id else base


def _issue(project, state, **extra):
    return Issue.objects.create(name="item", project=project, workspace=project.workspace, state=state, **extra)


@pytest.mark.contract
class TestActualEndDate:
    @pytest.mark.django_db
    def test_completing_fills_it_and_reopening_clears_it(self, project, states):
        issue = _issue(project, states["doing"])
        assert issue.actual_end_date is None

        issue.state = states["done"]
        issue.save()
        assert issue.actual_end_date == timezone.now().date()

        # another completed state keeps the date
        issue.state = states["shipped"]
        issue.save()
        assert issue.actual_end_date == timezone.now().date()

        issue.state = states["doing"]
        issue.save()
        issue.refresh_from_db()
        assert issue.actual_end_date is None and issue.completed_at is None

    @pytest.mark.django_db
    def test_uses_the_project_time_zone(self, project, states):
        from freezegun import freeze_time

        Project.objects.filter(pk=project.pk).update(timezone="Asia/Kolkata")
        project.refresh_from_db()
        with freeze_time("2026-12-04 20:00:00"):  # already 5 Dec, 01:30 in India
            issue = _issue(project, states["done"])
        assert issue.actual_end_date.isoformat() == "2026-12-05"

    @pytest.mark.django_db
    def test_a_date_entered_before_completion_is_kept(self, project, states):
        earlier = timezone.now().date() - timedelta(days=3)
        issue = _issue(project, states["doing"], actual_end_date=earlier)
        issue.state = states["done"]
        issue.save(update_fields=["state"])
        issue.refresh_from_db()
        assert issue.actual_end_date == earlier

    @pytest.mark.django_db
    def test_created_already_done_gets_today(self, project, states):
        issue = _issue(project, states["done"])
        assert issue.actual_end_date == timezone.now().date()

    @pytest.mark.django_db
    def test_can_be_edited_and_is_returned(self, session_client, workspace, project, states):
        issue = _issue(project, states["done"])
        day = (timezone.now() - timedelta(days=5)).date().isoformat()
        response = session_client.patch(
            _url(workspace.slug, project.id, issue.id), {"actual_end_date": day}, format="json"
        )
        assert response.status_code == status.HTTP_204_NO_CONTENT
        issue.refresh_from_db()
        assert issue.actual_end_date.isoformat() == day

        detail = session_client.get(_url(workspace.slug, project.id, issue.id)).json()
        assert detail["actual_end_date"] == day
        listed = session_client.get(_url(workspace.slug, project.id)).json()
        rows = listed["results"] if isinstance(listed, dict) else listed
        assert [r["actual_end_date"] for r in rows if r["id"] == str(issue.id)] == [day]

        ordered = session_client.get(_url(workspace.slug, project.id) + "?order_by=-actual_end_date")
        assert ordered.status_code == status.HTTP_200_OK

    @pytest.mark.django_db
    def test_editing_is_recorded_in_activity(self, project, states, create_user):
        from plane.bgtasks.issue_activities_task import track_actual_end_date

        issue = _issue(project, states["done"])
        activities = []
        track_actual_end_date(
            {"actual_end_date": "2026-11-30"},
            {"actual_end_date": "2026-12-01"},
            issue.id,
            project.id,
            project.workspace_id,
            create_user.id,
            activities,
            0,
        )
        assert len(activities) == 1
        assert (activities[0].field, activities[0].old_value, activities[0].new_value) == (
            "actual_end_date",
            "2026-12-01",
            "2026-11-30",
        )

    @pytest.mark.django_db
    def test_export_has_the_column(self, project, states):
        from plane.utils.exporters.schemas.issue import IssueExportSchema

        issue = _issue(project, states["done"])
        row = IssueExportSchema().serialize(issue, fields=["actual_end_date"])
        assert IssueExportSchema._declared_fields["actual_end_date"].label == "Actual End Date"
        assert row["actual_end_date"] == timezone.now().date().strftime("%a, %d %b %Y")

    @pytest.mark.django_db
    def test_team_pulse_judges_on_time_by_the_actual_end_date(self, session_client, workspace, project, states):
        today = timezone.now().date()
        # completed in the system today, but the work really ended before the due date
        issue = _issue(project, states["done"], target_date=today - timedelta(days=2))
        Issue.objects.filter(pk=issue.pk).update(
            created_at=timezone.now() - timedelta(days=10), actual_end_date=today - timedelta(days=3)
        )
        body = session_client.get(
            f"/api/workspaces/{workspace.slug}/projects/{project.id}/team-metrics/?days=30"
        ).json()
        totals = body["totals"]
        assert (totals["due"], totals["on_time"], totals["delayed"]) == (1, 1, 0)
