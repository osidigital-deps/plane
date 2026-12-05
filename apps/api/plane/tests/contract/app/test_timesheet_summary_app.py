# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for the weekly summary laid out for OSI's timesheet tool (fork feature)."""

import json
from datetime import date, datetime, timezone
from types import SimpleNamespace

import pytest

from plane.db.models import (
    Issue,
    IssueComment,
    IssueWorkLog,
    Project,
    ProjectMember,
    State,
    TimesheetActivity,
    TimesheetWeekSummary,
    User,
    WorkspaceMember,
)
from plane.utils.timesheet_summary import clean_note, fallback_note, osi_task_for

MONDAY = date(2026, 11, 30)
FRIDAY = date(2026, 12, 4)


@pytest.fixture
def project(db, workspace, create_user):
    project = Project.objects.create(name="DE Presales", identifier="DEPRE", workspace=workspace)
    ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=20, is_active=True)
    return project


@pytest.fixture
def todo(project, workspace):
    return State.objects.create(name="Todo", project=project, workspace=workspace, group="unstarted")


def _url(workspace):
    return f"/api/workspaces/{workspace.slug}/timesheets/summary/"


def _log(issue, user, day, minutes, activity=None, note=""):
    return IssueWorkLog.objects.create(
        issue=issue,
        project=issue.project,
        workspace=issue.workspace,
        member=user,
        day=day,
        minutes=minutes,
        activity=activity,
        note=note,
    )


@pytest.mark.unit
class TestRules:
    def test_activity_names_map_to_osi_tasks(self):
        assert osi_task_for("POC / demo") == "POC"
        assert osi_task_for("Meetings") == "Meeting"
        assert osi_task_for("Discovery") == "PreSales"
        assert osi_task_for("Proposal") == "PreSales"
        assert osi_task_for(None) == "PreSales"
        assert osi_task_for("Soft skills") == "Training / Softskills"
        assert osi_task_for("AWS certification") == "Training / Technical"

    def test_notes_lose_the_characters_osi_blanks(self):
        assert clean_note('Built A/B "chunker" #2 ~ it\'s done\\ok') == "Built A B chunker 2 it s done ok"
        long = clean_note("word " * 200)
        assert len(long) <= 300 and long.endswith("…")
        items = [
            {"identifier": "DEPRE-1", "name": "Small", "minutes": 30},
            {"identifier": "DEPRE-2", "name": "Big", "minutes": 240},
        ]
        assert fallback_note(items) == "DEPRE-2 Big; DEPRE-1 Small"


@pytest.mark.contract
class TestSummary:
    @pytest.mark.django_db
    def test_rows_follow_osi_project_and_task(self, session_client, workspace, project, todo, create_user):
        poc = TimesheetActivity.objects.create(project=project, name="POC / demo")
        discovery = TimesheetActivity.objects.create(project=project, name="Discovery")
        item = Issue.objects.create(name="File ingestion MCP", project=project, workspace=workspace, state=todo)
        _log(item, create_user, MONDAY, 120, poc)
        _log(item, create_user, MONDAY, 60, discovery)
        _log(item, create_user, FRIDAY, 240)

        body = session_client.get(f"{_url(workspace)}?week=2026-11-30").json()
        assert body["ready"] is True and body["written_by"] == ""
        rows = {row["osi_task"]: row for row in body["rows"]}
        assert set(rows) == {"POC", "PreSales"}
        assert {row["osi_project"] for row in body["rows"]} == {"OSI_DE Practice"}
        # discovery and the untagged Friday both count as presales
        assert rows["PreSales"]["minutes"] == 300
        assert rows["POC"]["days"]["2026-11-30"]["note"] == f"DEPRE-{item.sequence_id} File ingestion MCP"

    @pytest.mark.django_db
    def test_project_setting_moves_hours(self, session_client, workspace, project, todo, create_user):
        item = Issue.objects.create(name="Pipeline", project=project, workspace=workspace, state=todo)
        _log(item, create_user, MONDAY, 60)
        url = f"/api/workspaces/{workspace.slug}/projects/{project.id}/timesheets/osi/"
        saved = session_client.put(url, {"osi_project": "UEI Delivery", "osi_task": "Development"}, format="json")
        assert saved.status_code == 200 and saved.json()["osi_project"] == "UEI Delivery"
        (row,) = session_client.get(f"{_url(workspace)}?week=2026-11-30").json()["rows"]
        assert (row["osi_project"], row["osi_task"]) == ("UEI Delivery", "Development")

    @pytest.mark.django_db
    def test_only_project_admins_change_the_setting(self, workspace, project):
        from rest_framework.test import APIClient

        member = User.objects.create_user(email="dev@example.com", username="dev")
        WorkspaceMember.objects.create(workspace=workspace, member=member, role=15)
        ProjectMember.objects.create(workspace=workspace, project=project, member=member, role=15, is_active=True)
        client = APIClient()
        client.force_authenticate(user=member)
        url = f"/api/workspaces/{workspace.slug}/projects/{project.id}/timesheets/osi/"
        assert client.get(url).status_code == 200
        assert client.put(url, {"osi_project": "X"}, format="json").status_code == 403

    @pytest.mark.django_db
    def test_not_ready_before_friday_has_hours(self, session_client, workspace, project, todo, create_user):
        item = Issue.objects.create(name="Pipeline", project=project, workspace=workspace, state=todo)
        _log(item, create_user, date(2099, 1, 5), 60)
        body = session_client.get(f"{_url(workspace)}?week=2099-01-05").json()
        assert body["ready"] is False

    @pytest.mark.django_db
    def test_without_a_key_notes_stay_plain(self, session_client, workspace, project, todo, create_user, monkeypatch):
        monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
        item = Issue.objects.create(name="Pipeline", project=project, workspace=workspace, state=todo)
        _log(item, create_user, MONDAY, 60)
        response = session_client.post(_url(workspace), {"week": "2026-11-30"}, format="json")
        assert response.status_code == 503
        assert response.json()["rows"][0]["days"]["2026-11-30"]["note"].endswith("Pipeline")
        assert not TimesheetWeekSummary.objects.exists()

    @pytest.mark.django_db
    def test_claude_writes_the_notes(self, session_client, workspace, project, todo, create_user, monkeypatch):
        import anthropic

        monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
        item = Issue.objects.create(name="File ingestion MCP", project=project, workspace=workspace, state=todo)
        comment = IssueComment.objects.create(
            issue=item, project=project, workspace=workspace, actor=create_user, comment_html="<p>Chunker works</p>"
        )
        # written on the Monday the hours were logged
        IssueComment.objects.filter(id=comment.id).update(created_at=datetime(2026, 11, 30, 10, tzinfo=timezone.utc))
        _log(item, create_user, MONDAY, 180, note="chunking")
        sent = {}

        def create(**kwargs):
            sent.update(kwargs)
            payload = json.loads(kwargs["messages"][0]["content"])
            row = payload[0]["row"]
            text = json.dumps(
                {"notes": [{"row": row, "day": "2026-11-30", "note": "Built the PDF chunker / it's done"}]}
            )
            return SimpleNamespace(
                stop_reason="end_turn", model="claude-opus-5-5", content=[SimpleNamespace(type="text", text=text)]
            )

        fake = SimpleNamespace(beta=SimpleNamespace(messages=SimpleNamespace(create=create)))
        monkeypatch.setattr(anthropic, "Anthropic", lambda **_: fake)

        response = session_client.post(_url(workspace), {"week": "2026-11-30"}, format="json")
        assert response.status_code == 200, response.content
        assert response.json()["rows"][0]["days"]["2026-11-30"]["note"] == "Built the PDF chunker it s done"
        # the model saw the hours, the person's note and their comment
        day = json.loads(sent["messages"][0]["content"])[0]["days"][0]
        assert day["hours"] == 3 and day["work_items"][0]["note"] == "chunking"
        assert any("Chunker works" in line for line in day["work_items"][0]["done"])

        # kept: shown again without asking, until the hours change
        again = session_client.get(f"{_url(workspace)}?week=2026-11-30").json()
        assert again["written_by"] == "claude-opus-5-5" and not again["stale"]
        _log(item, create_user, date(2026, 12, 1), 60)
        later = session_client.get(f"{_url(workspace)}?week=2026-11-30").json()
        assert later["stale"] is True and later["written_by"] == ""
