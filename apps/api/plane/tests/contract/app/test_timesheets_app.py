# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for timesheets (fork feature)."""

from datetime import date

import pytest

from plane.db.models import (
    Issue,
    IssueActivity,
    IssueAssignee,
    IssueWorkLog,
    Module,
    ModuleIssue,
    Project,
    ProjectMember,
    State,
    TimesheetActivity,
    TimesheetItemApproval,
    TimesheetWeek,
    User,
    WorkspaceMember,
)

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


def _ws(slug):
    return f"/api/workspaces/{slug}"


def _issue(project, state, name="item", **extra):
    return Issue.objects.create(name=name, project=project, workspace=project.workspace, state=state, **extra)


def _put(client, slug, project_id, entries, week=MONDAY):
    return client.put(
        f"{_ws(slug)}/timesheets/week/",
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
        # open items stay pickable (a second activity on the same item is its own row)
        assert {str(epic.id), str(task.id)} <= {c["id"] for c in body["candidates"]}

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
        url = f"{_ws(workspace.slug)}/timesheets/week/?week=2026-11-30&member={create_user.id}"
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
        submit = f"{_ws(workspace.slug)}/timesheets/week/submit/"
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
        people = session_client.get(f"{_ws(workspace.slug)}/timesheets/review/?week=2026-11-30").json()["people"]
        mine = next(p for p in people if p["member_id"] == str(teammate.id))
        assert (mine["status"], mine["hours"]) == ("submitted", 4.0)
        review = f"{_ws(workspace.slug)}/timesheets/review/"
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
    def test_members_without_lines_see_nothing_to_review(self, teammate_client, workspace, project):
        url = f"{_ws(workspace.slug)}/timesheets/review/?week=2026-11-30"
        body = teammate_client.get(url).json()
        assert (body["is_admin"], body["items"], body["people"]) == (False, [], [])


def _member(workspace, project, email):
    user = User.objects.create_user(email=email, username=email.split("@")[0])
    WorkspaceMember.objects.create(workspace=workspace, member=user, role=15)
    ProjectMember.objects.create(workspace=workspace, project=project, member=user, role=15, is_active=True)
    return user


def _client(user):
    from rest_framework.test import APIClient

    client = APIClient()
    client.force_authenticate(user=user)
    return client


@pytest.mark.contract
class TestItemApprovals:
    """Each work item's hours go to its lead or a lead of its modules; any one of them can approve."""

    @pytest.fixture
    def setup(self, workspace, project, states, teammate):
        lead = _member(workspace, project, "lead@example.com")
        module_lead = _member(workspace, project, "modlead@example.com")
        outsider = _member(workspace, project, "other@example.com")
        led = _issue(project, states["todo"], name="Led item", lead=lead)
        in_module = _issue(project, states["todo"], name="Module item")
        module = Module.objects.create(name="Agents", project=project, workspace=workspace, lead=module_lead)
        ModuleIssue.objects.create(module=module, issue=in_module, project=project, workspace=workspace)
        unled = _issue(project, states["todo"], name="Nobody leads")
        return {
            "lead": lead,
            "module_lead": module_lead,
            "outsider": outsider,
            "led": led,
            "in_module": in_module,
            "unled": unled,
        }

    def _log_and_submit(self, client, workspace, project, items, minutes=60):
        response = _put(
            client,
            workspace.slug,
            project.id,
            [{"issue_id": str(item.id), "day": "2026-12-01", "minutes": minutes} for item in items],
        )
        assert response.status_code == 200, response.content
        submitted = client.post(f"{_ws(workspace.slug)}/timesheets/week/submit/", {"week": "2026-11-30"}, format="json")
        assert submitted.status_code == 200, submitted.content
        return submitted.json()

    def _review(self, client, workspace, project, member, items, action="approve", note=""):
        return client.post(
            f"{_ws(workspace.slug)}/timesheets/review/",
            {
                "week": "2026-11-30",
                "member_id": str(member.id),
                "issue_ids": [str(item.id) for item in items],
                "action": action,
                "note": note,
            },
            format="json",
        )

    @pytest.mark.django_db
    def test_admin_week_is_approved_on_submit(self, session_client, workspace, project, states, create_user):
        task = _issue(project, states["todo"])
        body = self._log_and_submit(session_client, workspace, project, [task])
        assert body["status"] == "approved"
        approval = TimesheetItemApproval.objects.get(issue=task)
        assert (approval.status, approval.minutes, approval.reviewed_by_id) == ("approved", 60, create_user.id)

    @pytest.mark.django_db
    def test_each_lead_approves_their_own_lines(self, teammate_client, workspace, project, teammate, setup):
        week = self._log_and_submit(teammate_client, workspace, project, [setup["led"], setup["in_module"]])
        assert week["status"] == "submitted"

        # each lead sees only the line they can approve, with its hours per day
        lead_view = _client(setup["lead"]).get(f"{_ws(workspace.slug)}/timesheets/review/?week=2026-11-30").json()
        (line,) = lead_view["items"]
        assert line["issue"]["name"] == "Led item" and line["minutes"] == 60 and line["status"] == "submitted"
        assert line["entries"]["2026-12-01"]["minutes"] == 60
        assert line["approvers"] == [str(setup["lead"].id)]
        assert (
            _client(setup["outsider"]).get(f"{_ws(workspace.slug)}/timesheets/review/?week=2026-11-30").json()["items"]
            == []
        )

        # nobody can act on a line that is not theirs
        assert (
            self._review(_client(setup["lead"]), workspace, project, teammate, [setup["in_module"]]).status_code == 403
        )
        assert self._review(_client(setup["outsider"]), workspace, project, teammate, [setup["led"]]).status_code == 403

        first = self._review(_client(setup["lead"]), workspace, project, teammate, [setup["led"]])
        assert first.status_code == 200, first.content
        assert first.json()["status"] == "submitted"  # still waiting on the module line
        second = self._review(_client(setup["module_lead"]), workspace, project, teammate, [setup["in_module"]])
        assert second.json()["status"] == "approved"

        grid = teammate_client.get(f"{_ws(workspace.slug)}/timesheets/week/?week=2026-11-30").json()
        assert grid["status"] == "approved"
        assert {row["name"]: row["approval"]["status"] for row in grid["rows"]} == {
            "Led item": "approved",
            "Module item": "approved",
        }

    @pytest.mark.django_db
    def test_send_back_one_line_reopens_the_week(self, teammate_client, workspace, project, teammate, setup):
        self._log_and_submit(teammate_client, workspace, project, [setup["led"], setup["in_module"]])
        self._review(_client(setup["lead"]), workspace, project, teammate, [setup["led"]])
        no_note = self._review(
            _client(setup["module_lead"]), workspace, project, teammate, [setup["in_module"]], action="reject"
        )
        assert no_note.status_code == 400
        sent_back = self._review(
            _client(setup["module_lead"]),
            workspace,
            project,
            teammate,
            [setup["in_module"]],
            action="reject",
            note="too much",
        )
        assert sent_back.json()["status"] == "rejected"
        assert "too much" in sent_back.json()["review_note"]

        # the week can be edited again; the approved line stays approved if its hours do not change
        fixed = _put(
            teammate_client,
            workspace.slug,
            project.id,
            [{"issue_id": str(setup["in_module"].id), "day": "2026-12-01", "minutes": 30}],
        )
        assert fixed.status_code == 200
        teammate_client.post(f"{_ws(workspace.slug)}/timesheets/week/submit/", {"week": "2026-11-30"}, format="json")
        statuses = dict(TimesheetItemApproval.objects.values_list("issue__name", "status"))
        assert statuses == {"Led item": "approved", "Module item": "submitted"}

        # changing an approved line's hours puts it up for approval again
        teammate_client.post(
            f"{_ws(workspace.slug)}/timesheets/week/submit/",
            {"week": "2026-11-30", "action": "withdraw"},
            format="json",
        )
        _put(
            teammate_client,
            workspace.slug,
            project.id,
            [{"issue_id": str(setup["led"].id), "day": "2026-12-02", "minutes": 15}],
        )
        teammate_client.post(f"{_ws(workspace.slug)}/timesheets/week/submit/", {"week": "2026-11-30"}, format="json")
        assert TimesheetItemApproval.objects.get(issue=setup["led"]).status == "submitted"

    @pytest.mark.django_db
    def test_no_lead_or_own_lead_falls_to_admins(self, session_client, workspace, project, states, teammate, setup):
        own = _issue(project, states["todo"], name="Self led", lead=teammate)
        self._log_and_submit(_client(teammate), workspace, project, [setup["unled"], own])
        # the submitter can't approve their own hours; nobody else leads these, so admins do
        assert self._review(_client(teammate), workspace, project, teammate, [own]).status_code == 403
        admin_view = session_client.get(f"{_ws(workspace.slug)}/timesheets/review/?week=2026-11-30").json()
        assert admin_view["is_admin"] and {line["approvers"] == [] for line in admin_view["items"]} == {True}
        # an admin approves everything waiting in one go
        response = session_client.post(
            f"{_ws(workspace.slug)}/timesheets/review/",
            {"week": "2026-11-30", "member_id": str(teammate.id), "action": "approve"},
            format="json",
        )
        assert response.json()["status"] == "approved" and response.json()["reviewed"] == 2

    @pytest.mark.django_db
    def test_lines_waiting_in_other_weeks_are_counted(self, teammate_client, workspace, project, teammate, setup):
        self._log_and_submit(teammate_client, workspace, project, [setup["led"]])
        body = _client(setup["lead"]).get(f"{_ws(workspace.slug)}/timesheets/review/?week=2026-12-07").json()
        assert body["items"] == [] and body["waiting_elsewhere"] == [{"week_start": "2026-11-30", "items": 1}]

    @pytest.mark.django_db
    def test_report_counts_hours_per_line(self, session_client, teammate_client, workspace, project, teammate, setup):
        self._log_and_submit(teammate_client, workspace, project, [setup["led"], setup["in_module"]], minutes=120)
        self._review(_client(setup["lead"]), workspace, project, teammate, [setup["led"]])
        totals = session_client.get(f"{_ws(workspace.slug)}/timesheets/report/?from=2026-11-30&to=2026-12-06").json()[
            "totals"
        ]
        assert (totals["approved_hours"], totals["submitted_hours"], totals["draft_hours"]) == (2.0, 2.0, 0.0)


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
        TimesheetWeek.objects.create(workspace=workspace, member=teammate, week_start=MONDAY, status="approved")

        body = session_client.get(f"{_ws(workspace.slug)}/timesheets/report/?from=2026-11-30&to=2026-12-13").json()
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
        own = teammate_client.get(f"{_ws(workspace.slug)}/timesheets/report/?from=2026-11-30&to=2026-12-13").json()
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


def _project(workspace, identifier, admins=(), members=()):
    project = Project.objects.create(name=identifier.title(), identifier=identifier, workspace=workspace)
    for user in admins:
        ProjectMember.objects.create(workspace=workspace, project=project, member=user, role=20, is_active=True)
    for user in members:
        ProjectMember.objects.create(workspace=workspace, project=project, member=user, role=15, is_active=True)
    todo = State.objects.create(name="Todo", project=project, workspace=workspace, group="unstarted")
    return project, todo


@pytest.mark.contract
class TestWorkspaceWeek:
    """One week per person per workspace, with work items from every project they belong to."""

    @pytest.mark.django_db
    def test_one_week_across_projects(self, teammate_client, workspace, project, states, teammate, create_user):
        other_admin = User.objects.create_user(email="pm@example.com", username="pm")
        WorkspaceMember.objects.create(workspace=workspace, member=other_admin, role=15)
        other, other_todo = _project(workspace, "PRE", admins=[other_admin], members=[teammate])
        hidden, hidden_todo = _project(workspace, "HID", admins=[create_user])
        here = _issue(project, states["todo"], name="Build")
        there = _issue(other, other_todo, name="Proposal")
        _issue(hidden, hidden_todo, name="Not mine")

        week = teammate_client.get(f"{_ws(workspace.slug)}/timesheets/week/?week=2026-11-30").json()
        assert {c["name"] for c in week["candidates"]} == {"Build", "Proposal"}

        response = _put(
            teammate_client,
            workspace.slug,
            None,
            [
                {"issue_id": str(here.id), "day": "2026-12-01", "minutes": 120},
                {"issue_id": str(there.id), "day": "2026-12-01", "minutes": 60},
            ],
        )
        assert response.status_code == 200, response.content
        assert {row["project_id"] for row in response.json()["rows"]} == {str(project.id), str(other.id)}
        # a project the person is not in is off limits
        blocked = _put(
            teammate_client,
            workspace.slug,
            None,
            [{"issue_id": str(Issue.objects.get(name="Not mine").id), "day": "2026-12-01", "minutes": 30}],
        )
        assert blocked.status_code == 400

        submitted = teammate_client.post(
            f"{_ws(workspace.slug)}/timesheets/week/submit/", {"week": "2026-11-30"}, format="json"
        )
        assert submitted.json()["status"] == "submitted"
        assert TimesheetWeek.objects.filter(member=teammate).count() == 1

        # the other project's admin sees and approves only that project's line
        pm = _client(other_admin)
        lines = pm.get(f"{_ws(workspace.slug)}/timesheets/review/?week=2026-11-30").json()["items"]
        assert [line["issue"]["name"] for line in lines] == ["Proposal"]
        approved = pm.post(
            f"{_ws(workspace.slug)}/timesheets/review/",
            {"week": "2026-11-30", "member_id": str(teammate.id), "action": "approve"},
            format="json",
        )
        assert approved.json()["reviewed"] == 1 and approved.json()["status"] == "submitted"

        # their report covers the project they run; the person sees their own hours everywhere
        report = pm.get(f"{_ws(workspace.slug)}/timesheets/report/?from=2026-11-30&to=2026-12-06").json()
        assert report["scope"] == "project" and report["totals"]["hours"] == 1.0
        own = teammate_client.get(f"{_ws(workspace.slug)}/timesheets/report/?from=2026-11-30&to=2026-12-06").json()
        assert own["scope"] == "member" and own["totals"]["hours"] == 3.0
        scoped = teammate_client.get(
            f"{_ws(workspace.slug)}/timesheets/report/?from=2026-11-30&to=2026-12-06&project={other.id}"
        ).json()
        assert scoped["totals"]["hours"] == 1.0
        everything = (
            _client(create_user).get(f"{_ws(workspace.slug)}/timesheets/report/?from=2026-11-30&to=2026-12-06").json()
        )
        assert everything["totals"]["hours"] == 3.0
        assert {row["project_id"]: row["hours"] for row in everything["by_project"]} == {
            str(project.id): 2.0,
            str(other.id): 1.0,
        }

    @pytest.mark.django_db
    def test_project_admin_hours_are_approved_on_submit(self, workspace, teammate):
        mine, todo = _project(workspace, "OWN", admins=[teammate])
        task = _issue(mine, todo)
        client = _client(teammate)
        _put(client, workspace.slug, None, [{"issue_id": str(task.id), "day": "2026-12-01", "minutes": 60}])
        body = client.post(f"{_ws(workspace.slug)}/timesheets/week/submit/", {"week": "2026-11-30"}, format="json")
        assert body.json()["status"] == "approved"


@pytest.mark.contract
class TestActivities:
    @pytest.mark.django_db
    def test_presales_activities(self, session_client, teammate_client, workspace, project, states, teammate):
        url = f"{_base(workspace.slug, project.id)}/timesheets/activities/"
        assert teammate_client.post(url, {"name": "Discovery"}, format="json").status_code == 403
        created = session_client.post(url, {"preset": "presales"}, format="json")
        assert created.status_code == 201, created.content
        names = [row["name"] for row in created.json()]
        assert names[:4] == ["Discovery", "Architecture & design", "POC / demo", "Proposal"]
        assert session_client.post(url, {"name": "proposal"}, format="json").status_code == 409
        activities = {row["name"]: row["id"] for row in teammate_client.get(url).json()}

        task = _issue(project, states["todo"], name="Acme RFP")
        missing = _put(
            teammate_client, workspace.slug, None, [{"issue_id": str(task.id), "day": "2026-12-01", "minutes": 60}]
        )
        assert missing.status_code == 400 and "activity" in missing.json()["error"]

        response = _put(
            teammate_client,
            workspace.slug,
            None,
            [
                {"issue_id": str(task.id), "activity_id": activities["Discovery"], "day": "2026-12-01", "minutes": 90},
                {"issue_id": str(task.id), "activity_id": activities["Proposal"], "day": "2026-12-01", "minutes": 150},
            ],
        )
        assert response.status_code == 200, response.content
        body = response.json()
        assert sorted((row["activity_name"], row["minutes"]) for row in body["rows"]) == [
            ("Discovery", 90),
            ("Proposal", 150),
        ]
        assert [a["name"] for a in body["activities"][str(project.id)]][:2] == ["Discovery", "Architecture & design"]

        # logging from the work item needs an activity too
        log_url = f"{_base(workspace.slug, project.id)}/issues/{task.id}/work-logs/"
        assert teammate_client.post(log_url, {"day": "2026-12-02", "minutes": 30}, format="json").status_code == 400
        logged = teammate_client.post(
            log_url, {"day": "2026-12-02", "minutes": 30, "activity_id": activities["POC / demo"]}, format="json"
        )
        assert logged.status_code == 200, logged.content
        assert {row["activity"]: row["minutes"] for row in logged.json()["by_activity"]} == {
            "Proposal": 150,
            "Discovery": 90,
            "POC / demo": 30,
        }

        # one person's week goes to review as one line per work item, split by activity
        teammate_client.post(f"{_ws(workspace.slug)}/timesheets/week/submit/", {"week": "2026-11-30"}, format="json")
        (line,) = session_client.get(f"{_ws(workspace.slug)}/timesheets/review/?week=2026-11-30").json()["items"]
        assert line["minutes"] == 270 and line["activities"][0] == {"name": "Proposal", "minutes": 150}

        report = session_client.get(f"{_ws(workspace.slug)}/timesheets/report/?from=2026-11-30&to=2026-12-06").json()
        assert {row["activity"]: row["hours"] for row in report["by_activity"]} == {
            "Proposal": 2.5,
            "Discovery": 1.5,
            "POC / demo": 0.5,
        }

        # an activity with hours is switched off, not deleted; an unused one goes away
        removed = session_client.delete(f"{url}{activities['Discovery']}/")
        assert {row["name"]: row["is_active"] for row in removed.json()}["Discovery"] is False
        session_client.delete(f"{url}{activities['Meetings']}/")
        assert not TimesheetActivity.objects.filter(name="Meetings").exists()
        assert IssueWorkLog.objects.filter(activity__name="Discovery").exists()


@pytest.mark.contract
class TestPicker:
    """The work items offered for new time: the person's own (assignee or lead) first, Done ones included,
    those in play in the week flagged; others' open items after them; nothing cancelled."""

    @pytest.mark.django_db
    def test_candidates(self, teammate_client, workspace, project, states, teammate, create_user):
        from datetime import datetime, timezone as tz

        started = State.objects.create(name="Doing", project=project, workspace=workspace, group="started")
        cancelled = State.objects.create(name="Dropped", project=project, workspace=workspace, group="cancelled")

        def mine(name, state, **extra):
            item = _issue(project, state, name=name, **extra)
            IssueAssignee.objects.create(issue=item, assignee=teammate, project=project, workspace=workspace)
            return item

        mine("Doing now", started)
        done_now = mine("Done this week", states["done"])
        done_old = mine("Done in October", states["done"])
        Issue.objects.filter(pk=done_now.pk).update(completed_at=datetime(2026, 12, 2, 10, tzinfo=tz.utc))
        Issue.objects.filter(pk=done_old.pk).update(completed_at=datetime(2026, 10, 2, 10, tzinfo=tz.utc))
        mine("Due this week", states["todo"], target_date=date(2026, 12, 3))
        mine("Someday", states["todo"])
        mine("Dropped", cancelled)
        _issue(project, states["todo"], name="I lead it", lead=teammate)
        _issue(project, states["todo"], name="Someone else's")
        _issue(project, states["done"], name="Someone else's, done")
        # someone else's item the person moved to Done this week: it was their work too
        helped = _issue(project, states["done"], name="Helped finish")
        moved = IssueActivity.objects.create(
            issue=helped, project=project, workspace=workspace, actor=teammate, field="state", verb="updated"
        )
        IssueActivity.objects.filter(pk=moved.pk).update(created_at=datetime(2026, 12, 2, 9, tzinfo=tz.utc))

        week = teammate_client.get(f"{_ws(workspace.slug)}/timesheets/week/?week=2026-11-30").json()
        by_name = {c["name"]: c for c in week["candidates"]}
        assert set(by_name) == {
            "Doing now",
            "Done this week",
            "Done in October",
            "Due this week",
            "Someday",
            "I lead it",
            "Someone else's",
            "Helped finish",
        }
        assert {name for name, c in by_name.items() if c["this_week"]} == {
            "Doing now",
            "Done this week",
            "Due this week",
            "Helped finish",
        }
        assert {name for name, c in by_name.items() if c["moved"]} == {"Helped finish"}
        assert by_name["I lead it"]["mine"] and not by_name["Someone else's"]["mine"]
        assert by_name["Done in October"]["state_group"] == "completed"
        # the person's own come first, those in play this week before the rest
        names = [c["name"] for c in week["candidates"]]
        assert set(names[:3]) == {"Doing now", "Done this week", "Due this week"}
        assert set(names[-2:]) == {"Helped finish", "Someone else's"}

        # Done items take time like any other
        response = _put(
            teammate_client, workspace.slug, None, [{"issue_id": str(done_old.id), "day": "2026-12-01", "minutes": 30}]
        )
        assert response.status_code == 200, response.content
