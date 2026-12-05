# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests: timesheets over the public API (API key), as the Plane MCP server uses them.

The rules themselves are covered by contract/app/test_timesheets_app.py; these check that the same flows work with
an API key and that the same people are refused.
"""

import pytest
from rest_framework.test import APIClient

from plane.db.models import APIToken, Issue, IssueWorkLog, Project, ProjectMember, State, User, WorkspaceMember

WEEK = "2026-11-30"


@pytest.fixture
def project(db, workspace, create_user):
    project = Project.objects.create(name="Hours", identifier="HRS", workspace=workspace)
    ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=20, is_active=True)
    return project


@pytest.fixture
def task(db, workspace, project):
    state = State.objects.create(name="Todo", project=project, workspace=workspace, group="unstarted")
    return Issue.objects.create(name="Proposal", project=project, workspace=workspace, state=state)


def _key_client(workspace, project, email, role):
    user = User.objects.create_user(email=email, username=email.split("@")[0])
    WorkspaceMember.objects.create(workspace=workspace, member=user, role=role)
    if project is not None:
        ProjectMember.objects.create(workspace=workspace, project=project, member=user, role=role, is_active=True)
    token = APIToken.objects.create(user=user, label=email, token=f"token-{email}")
    client = APIClient()
    client.credentials(HTTP_X_API_KEY=token.token)
    return user, client


def _ws(workspace):
    return f"/api/v1/workspaces/{workspace.slug}"


def _project(workspace, project):
    return f"{_ws(workspace)}/projects/{project.id}"


@pytest.mark.contract
class TestTimesheetsOverApiKey:
    @pytest.mark.django_db
    def test_log_on_work_item_then_week_submit_and_approve(self, api_key_client, workspace, project, task):
        dev, dev_client = _key_client(workspace, project, "dev@plane.so", 15)

        logged = dev_client.post(
            f"{_project(workspace, project)}/work-items/{task.id}/work-logs/",
            {"day": "2026-12-01", "minutes": 90, "note": "outline"},
            format="json",
        )
        assert logged.status_code == 200, logged.content
        assert IssueWorkLog.objects.filter(issue=task, member=dev).values_list("minutes", flat=True)[0] == 90
        # the issues/ alias reaches the same view
        assert dev_client.get(f"{_project(workspace, project)}/issues/{task.id}/work-logs/").status_code == 200

        week = dev_client.get(f"{_ws(workspace)}/timesheets/week/", {"week": WEEK})
        assert week.status_code == 200 and week.json()["total_minutes"] == 90

        changed = dev_client.put(
            f"{_ws(workspace)}/timesheets/week/",
            {"week": WEEK, "entries": [{"issue_id": str(task.id), "day": "2026-12-02", "minutes": 60}]},
            format="json",
        )
        assert changed.status_code == 200 and changed.json()["total_minutes"] == 150

        submitted = dev_client.post(f"{_ws(workspace)}/timesheets/week/submit/", {"week": WEEK}, format="json")
        assert submitted.status_code == 200 and submitted.json()["status"] == "submitted"

        queue = api_key_client.get(f"{_ws(workspace)}/timesheets/review/", {"week": WEEK}).json()
        assert any(p["member_id"] == str(dev.id) and p["status"] == "submitted" for p in queue["people"])
        approved = api_key_client.post(
            f"{_ws(workspace)}/timesheets/review/",
            {"week": WEEK, "member_id": str(dev.id), "action": "approve"},
            format="json",
        )
        assert approved.status_code == 200 and approved.json()["status"] == "approved"

        totals = api_key_client.get(f"{_ws(workspace)}/timesheets/report/", {"from": WEEK, "to": "2026-12-06"}).json()[
            "totals"
        ]
        assert totals["approved_hours"] == 2.5

    @pytest.mark.django_db
    def test_activities_are_for_project_admins_to_manage(self, api_key_client, workspace, project):
        _, dev_client = _key_client(workspace, project, "dev2@plane.so", 15)
        url = f"{_project(workspace, project)}/timesheets/activities/"
        assert dev_client.post(url, {"name": "Discovery"}, format="json").status_code == 403
        created = api_key_client.post(url, {"preset": "presales"}, format="json")
        assert created.status_code == 201, created.content
        assert "Discovery" in [row["name"] for row in dev_client.get(url).json()]

    @pytest.mark.django_db
    def test_osi_mapping_reads_and_admin_writes(self, api_key_client, workspace, project):
        url = f"{_project(workspace, project)}/timesheets/osi/"
        assert api_key_client.get(url).status_code == 200
        response = api_key_client.put(url, {"osi_project": "HAEA", "osi_task": "Presales"}, format="json")
        assert response.status_code == 200, response.content
        assert api_key_client.get(url).json()["osi_project"] == "HAEA"

    @pytest.mark.django_db
    def test_guests_and_outsiders_cannot_log(self, workspace, project, task):
        _, guest = _key_client(workspace, project, "guest@plane.so", 5)
        url = f"{_project(workspace, project)}/work-items/{task.id}/work-logs/"
        assert guest.post(url, {"day": "2026-12-01", "minutes": 30}, format="json").status_code == 403
        _, outsider = _key_client(workspace, None, "out@plane.so", 15)
        assert outsider.post(url, {"day": "2026-12-01", "minutes": 30}, format="json").status_code == 403

    @pytest.mark.django_db
    def test_no_api_key_is_refused(self, workspace):
        assert APIClient().get(f"{_ws(workspace)}/timesheets/week/").status_code == 401
