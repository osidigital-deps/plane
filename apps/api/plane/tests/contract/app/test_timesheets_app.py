# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for timesheets (fork feature)."""

from datetime import date

import pytest

from plane.db.models import Issue, IssueAssignee, IssueWorkLog, Project, ProjectMember, State, TimesheetWeek, User
from plane.db.models import WorkspaceMember

MONDAY = date(2026, 11, 30)


@pytest.fixture
def project(db, workspace, create_user):
    project = Project.objects.create(name="Hours", identifier="HRS", workspace=workspace)
    ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=20, is_active=True)
    return project


@pytest.fixture
def states(project, workspace):
    def make(name, group):
        return State.objects.create(name=name, project=project, workspace=workspace, group=group)

    return {"todo": make("Todo", "unstarted"), "done": make("Done", "completed")}


@pytest.fixture
def teammate(workspace, project):
    user = User.objects.create_user(email="dev@example.com", username="dev")
    WorkspaceMember.objects.create(workspace=workspace, member=user, role=15)
    ProjectMember.objects.create(workspace=workspace, project=project, member=user, role=15, is_active=True)
    return user


@pytest.fixture
def teammate_client(teammate):
    from rest_framework.test import APIClient

    client = APIClient()
    client.force_authenticate(user=teammate)
    return client


def _base(slug, project_id):
    return f"/api/workspaces/{slug}/projects/{project_id}"


def _issue(project, state, name="item", **extra):
    return Issue.objects.create(name=name, project=project, workspace=project.workspace, state=state, **extra)


def _put(client, slug, project_id, entries, week=MONDAY):
    return client.put(
        f"{_base(slug, project_id)}/timesheets/week/",
        {"week": week.isoformat(), "entries": entries},
        format="json",
    )


@pytest.mark.contract
class TestWeek:
    @pytest.mark.django_db
    def test_log_change_and_clear_hours(self, session_client, workspace, project, states):
        epic = _issue(project, states["todo"], name="Campaign agent")
        task = _issue(project, states["todo"], name="Copy", parent=epic)
        response = _put(
            session_client,
            workspace.slug,
            project.id,
            [
                {"issue_id": str(task.id), "day": "2026-11-30", "minutes": 90},
                {"issue_id": str(task.id), "day": "2026-12-01", "minutes": 120, "note": "drafts"},
            ],
        )
        assert response.status_code == 200, response.content
        body = response.json()
        assert body["week_start"] == "2026-11-30" and body["total_minutes"] == 210
        (row,) = body["rows"]
        assert row["name"] == "Copy" and row["epic"]["name"] == "Campaign agent"
        assert row["entries"]["2026-12-01"] == {"minutes": 120, "note": "drafts"}
        # the epic is a candidate, the logged item is not offered twice
        assert str(epic.id) in {c["id"] for c in body["candidates"]}
        assert str(task.id) not in {c["id"] for c in body["candidates"]}

        # setting a cell replaces it; 0 clears it
        _put(
            session_client, workspace.slug, project.id, [{"issue_id": str(task.id), "day": "2026-11-30", "minutes": 60}]
        )
        _put(
            session_client, workspace.slug, project.id, [{"issue_id": str(task.id), "day": "2026-12-01", "minutes": 0}]
        )
        assert list(IssueWorkLog.objects.filter(issue=task).values_list("day", "minutes")) == [(MONDAY, 60)]

    @pytest.mark.django_db
    def test_rejects_bad_entries(self, session_client, workspace, project, states):
        task = _issue(project, states["todo"])
        bad_day = _put(
            session_client, workspace.slug, project.id, [{"issue_id": str(task.id), "day": "2026-12-07", "minutes": 60}]
        )
        assert bad_day.status_code == 400
        too_much = _put(
            session_client,
            workspace.slug,
            project.id,
            [
                {"issue_id": str(task.id), "day": "2026-11-30", "minutes": 20 * 60},
                {"issue_id": str(_issue(project, states["todo"]).id), "day": "2026-11-30", "minutes": 5 * 60},
            ],
        )
        assert too_much.status_code == 400
        assert not IssueWorkLog.objects.exists()  # nothing half-saved

    @pytest.mark.django_db
    def test_members_cannot_read_others(self, teammate_client, session_client, workspace, project, create_user):
        url = f"{_base(workspace.slug, project.id)}/timesheets/week/?week=2026-11-30&member={create_user.id}"
        assert teammate_client.get(url).status_code == 403
        assert session_client.get(url).status_code == 200


@pytest.mark.contract
class TestSubmitAndReview:
    @pytest.mark.django_db
    def test_submit_locks_review_approves_or_sends_back(
        self, teammate_client, session_client, workspace, project, states, teammate
    ):
        task = _issue(project, states["todo"])
        base = _base(workspace.slug, project.id)
        submit = f"{base}/timesheets/week/submit/"
        assert teammate_client.post(submit, {"week": "2026-11-30"}, format="json").status_code == 400  # nothing logged

        logged = _put(
            teammate_client,
            workspace.slug,
            project.id,
            [{"issue_id": str(task.id), "day": "2026-12-02", "minutes": 240}],
        )
        assert logged.status_code == 200, logged.content
        submitted = teammate_client.post(submit, {"week": "2026-11-30"}, format="json")
        assert submitted.status_code == 200, submitted.content
        assert submitted.json()["status"] == "submitted"
        locked = _put(
            teammate_client,
            workspace.slug,
            project.id,
            [{"issue_id": str(task.id), "day": "2026-12-02", "minutes": 30}],
        )
        assert locked.status_code == 409
        log_on_item = teammate_client.post(
            f"{base}/issues/{task.id}/work-logs/", {"day": "2026-12-03", "minutes": 30}, format="json"
        )
        assert log_on_item.status_code == 409

        # the admin sees it waiting and sends it back with a note
        people = session_client.get(f"{base}/timesheets/review/?week=2026-11-30").json()["people"]
        mine = next(p for p in people if p["member_id"] == str(teammate.id))
        assert (mine["status"], mine["hours"]) == ("submitted", 4.0)
        review = f"{base}/timesheets/review/"
        sent_back = session_client.post(
            review,
            {"week": "2026-11-30", "member_id": str(teammate.id), "action": "reject", "note": "split it"},
            format="json",
        )
        assert sent_back.json()["status"] == "rejected"
        # editable again, then resubmitted and approved
        assert (
            _put(
                teammate_client,
                workspace.slug,
                project.id,
                [{"issue_id": str(task.id), "day": "2026-12-02", "minutes": 180}],
            ).status_code
            == 200
        )
        teammate_client.post(submit, {"week": "2026-11-30"}, format="json")
        approved = session_client.post(
            review, {"week": "2026-11-30", "member_id": str(teammate.id), "action": "approve"}, format="json"
        )
        assert approved.json()["status"] == "approved"
        assert (
            teammate_client.post(submit, {"week": "2026-11-30", "action": "withdraw"}, format="json").status_code == 409
        )

    @pytest.mark.django_db
    def test_only_admins_review(self, teammate_client, workspace, project):
        url = f"{_base(workspace.slug, project.id)}/timesheets/review/?week=2026-11-30"
        assert teammate_client.get(url).status_code == 403


@pytest.mark.contract
class TestReport:
    @pytest.mark.django_db
    def test_hours_by_person_epic_week_and_item(
        self, session_client, teammate_client, workspace, project, states, create_user, teammate
    ):
        epic = _issue(project, states["todo"], name="Campaign agent")
        copy = _issue(project, states["todo"], name="Copy", parent=epic)
        ads = _issue(project, states["done"], name="Ads", parent=epic)
        loose = _issue(project, states["todo"], name="Bug fix")
        for issue, member, day, minutes in (
            (copy, create_user, date(2026, 11, 30), 120),
            (ads, teammate, date(2026, 12, 1), 300),
            (epic, teammate, date(2026, 12, 8), 60),
            (loose, create_user, date(2026, 12, 9), 30),
        ):
            IssueWorkLog.objects.create(project=project, issue=issue, member=member, day=day, minutes=minutes)
        TimesheetWeek.objects.create(project=project, member=teammate, week_start=MONDAY, status="approved")

        body = session_client.get(
            f"{_base(workspace.slug, project.id)}/timesheets/report/?from=2026-11-30&to=2026-12-13"
        ).json()
        assert body["totals"]["hours"] == 8.5 and body["totals"]["approved_hours"] == 5.0
        assert body["totals"]["epics"] == 1
        by_epic = {(row["epic"] or {}).get("name"): row["hours"] for row in body["by_epic"]}
        assert by_epic == {"Campaign agent": 8.0, None: 0.5}
        assert [w["hours"] for w in body["by_week"]] == [7.0, 1.5]
        people = {row["member_id"]: row for row in body["by_member"]}
        assert people[str(teammate.id)]["approved_hours"] == 5.0 and people[str(teammate.id)]["draft_hours"] == 1.0
        assert body["by_work_item"][0]["name"] == "Ads"
        assert len(body["by_day"]) == 14

        # a member sees only their own hours
        own = teammate_client.get(
            f"{_base(workspace.slug, project.id)}/timesheets/report/?from=2026-11-30&to=2026-12-13"
        ).json()
        assert own["scope"] == "member" and own["totals"]["hours"] == 6.0

    @pytest.mark.django_db
    def test_work_item_rolls_up_sub_items(self, session_client, workspace, project, states, teammate, create_user):
        epic = _issue(project, states["todo"], name="Campaign agent")
        child = _issue(project, states["todo"], name="Copy", parent=epic)
        grandchild = _issue(project, states["todo"], name="Headline", parent=child)
        IssueAssignee.objects.create(issue=child, assignee=teammate, project=project, workspace=workspace)
        base = _base(workspace.slug, project.id)
        response = session_client.post(
            f"{base}/issues/{epic.id}/work-logs/", {"day": "2026-12-01", "minutes": 45}, format="json"
        )
        assert response.status_code == 200, response.content
        session_client.post(
            f"{base}/issues/{epic.id}/work-logs/", {"day": "2026-12-01", "minutes": 15, "note": "sync"}, format="json"
        )
        IssueWorkLog.objects.create(project=project, issue=grandchild, member=teammate, day=MONDAY, minutes=100)

        body = session_client.get(f"{base}/issues/{epic.id}/work-logs/").json()
        assert (body["minutes"], body["sub_item_minutes"], body["total_minutes"]) == (60, 100, 160)
        assert body["logs"][0]["note"] == "sync"

    @pytest.mark.django_db
    def test_logged_time_moves_with_the_work_item(self, session_client, workspace, project, states, create_user):
        target = Project.objects.create(name="Other", identifier="OTH", workspace=workspace)
        ProjectMember.objects.create(workspace=workspace, project=target, member=create_user, role=20, is_active=True)
        State.objects.create(name="Todo", project=target, workspace=workspace, group="unstarted", default=True)
        task = _issue(project, states["todo"])
        IssueWorkLog.objects.create(project=project, issue=task, member=create_user, day=MONDAY, minutes=30)
        response = session_client.post(
            f"{_base(workspace.slug, project.id)}/issues/{task.id}/move/",
            {"target_project_id": str(target.id)},
            format="json",
        )
        assert response.status_code == 200, response.content
        assert IssueWorkLog.objects.get(issue=task).project_id == target.id
