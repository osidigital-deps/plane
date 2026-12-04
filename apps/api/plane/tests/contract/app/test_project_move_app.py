# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for moving a whole project to another workspace (fork admin utility)."""

import pytest
from django.utils import timezone

from plane.db.models import (
    Cycle,
    CycleIssue,
    FileAsset,
    Issue,
    IssueComment,
    IssueRelation,
    IssueType,
    IssueView,
    IssueWorkLog,
    Label,
    Module,
    ModuleIssue,
    Page,
    PageLog,
    Profile,
    Project,
    ProjectIssueType,
    ProjectMember,
    ProjectPage,
    State,
    TimesheetActivity,
    TimesheetItemApproval,
    TimesheetWeek,
    User,
    UserFavorite,
    Workspace,
    WorkspaceMember,
)
from plane.db.models.issue import IssueLabel
from plane.utils.project_move import (
    ProjectMoveError,
    execute_project_move,
    plan_project_move,
    row_counts,
    stale_rows,
)


def _project(workspace, user, name, identifier):
    project = Project.objects.create(name=name, identifier=identifier, workspace=workspace)
    ProjectMember.objects.create(workspace=workspace, project=project, member=user, role=20, is_active=True)
    return project


def _user(email, workspace, ws_role, project=None, project_role=15):
    user = User.objects.create_user(email=email, username=email.split("@")[0])
    WorkspaceMember.objects.create(workspace=workspace, member=user, role=ws_role)
    if project is not None:
        ProjectMember.objects.create(
            workspace=workspace, project=project, member=user, role=project_role, is_active=True
        )
    return user


@pytest.fixture
def target(create_user):
    ws = Workspace.objects.create(name="Digital Engineering", owner=create_user, slug="digital-eng")
    WorkspaceMember.objects.create(workspace=ws, member=create_user, role=20)
    return ws


@pytest.fixture
def setup(workspace, create_user):
    """A project with something in every kind of table, next to a project that stays behind."""
    project = _project(workspace, create_user, "UEI", "UEI")
    other = _project(workspace, create_user, "Stays", "STY")
    todo = State.objects.create(name="Todo", project=project, group="unstarted", default=True)
    other_state = State.objects.create(name="Todo", project=other, group="unstarted", default=True)

    task_type = IssueType.objects.create(workspace=workspace, name="Task", is_default=True)
    ProjectIssueType.objects.create(project=project, issue_type=task_type, is_default=True)

    first = Issue.objects.create(name="first", project=project, state=todo, type=task_type)
    second = Issue.objects.create(name="second", project=project, state=todo, parent=first)
    outside = Issue.objects.create(name="outside", project=other, state=other_state)
    child_of_outside = Issue.objects.create(name="child", project=project, state=todo, parent=outside)
    gone = Issue.objects.create(name="deleted", project=project, state=todo)
    Issue.objects.filter(pk=gone.pk).update(deleted_at=timezone.now())

    project_label = Label.objects.create(name="Bug", project=project, workspace=workspace)
    workspace_label = Label.objects.create(name="Org-wide", workspace=workspace)
    IssueLabel.objects.create(issue=first, label=project_label, project=project)
    IssueLabel.objects.create(issue=first, label=workspace_label, project=project)

    cycle = Cycle.objects.create(name="Sprint 1", project=project, owned_by=create_user)
    CycleIssue.objects.create(cycle=cycle, issue=first, project=project)
    module = Module.objects.create(name="Core", project=project)
    ModuleIssue.objects.create(module=module, issue=second, project=project)
    IssueView.objects.create(name="Mine", project=project, workspace=workspace, owned_by=create_user)
    IssueComment.objects.create(issue=first, project=project, comment_html="<p>hi</p>", actor=create_user)
    IssueRelation.objects.create(issue=first, related_issue=outside, project=project, relation_type="relates_to")
    activity = TimesheetActivity.objects.create(name="Discovery", project=project)
    monday = timezone.now().date() - timezone.timedelta(days=timezone.now().date().weekday())
    IssueWorkLog.objects.create(
        project=project, issue=first, member=create_user, day=monday, minutes=30, activity=activity
    )
    IssueWorkLog.objects.create(project=other, issue=outside, member=create_user, day=monday, minutes=45)
    week = TimesheetWeek.objects.create(
        workspace=workspace, member=create_user, week_start=monday, status="submitted", submitted_at=timezone.now()
    )
    TimesheetItemApproval.objects.create(week=week, issue=first, project=project, minutes=30)
    TimesheetItemApproval.objects.create(week=week, issue=outside, project=other, minutes=45)
    FileAsset.objects.create(
        issue=first, workspace=workspace, project=project, asset="ws/a.png", entity_type="ISSUE_ATTACHMENT"
    )

    page = Page.objects.create(workspace=workspace, owned_by=create_user, name="Notes")
    ProjectPage.objects.create(workspace=workspace, project=project, page=page)
    PageLog.objects.create(workspace=workspace, page=page, entity_identifier=first.id, entity_name="issue")
    FileAsset.objects.create(workspace=workspace, page=page, asset="ws/p.png", entity_type="PAGE_DESCRIPTION")
    folder = UserFavorite.objects.create(
        workspace=workspace, user=create_user, entity_type="folder", name="Mine", is_folder=True
    )
    UserFavorite.objects.create(
        workspace=workspace,
        project=project,
        user=create_user,
        entity_type="project",
        entity_identifier=project.id,
        parent=folder,
    )

    teammate = _user("mate@example.com", workspace, 15, project)
    boss = _user("boss@example.com", workspace, 20, project, project_role=20)
    visitor = _user("guest@example.com", workspace, 5, project, project_role=5)
    # reviews work in the project without being a member of it; must still be able to open it
    reviewer = _user("reviewer@example.com", workspace, 15)
    Issue.objects.filter(pk=first.pk).update(reviewer=reviewer)
    leaver = _user("leaver@example.com", workspace, 15)
    WorkspaceMember.objects.filter(member=leaver).update(is_active=False)
    Issue.objects.filter(pk=second.pk).update(reviewer=leaver)
    Profile.objects.update_or_create(user=teammate, defaults={"last_workspace_id": workspace.id})

    return {
        "project": project,
        "other": other,
        "first": first,
        "second": second,
        "outside": outside,
        "child_of_outside": child_of_outside,
        "gone": gone,
        "task_type": task_type,
        "workspace_label": workspace_label,
        "page": page,
        "teammate": teammate,
        "boss": boss,
        "visitor": visitor,
        "week": week,
        "activity": activity,
    }


@pytest.mark.contract
class TestProjectMove:
    @pytest.mark.django_db
    def test_moves_everything_and_keeps_numbers(self, workspace, target, create_user, setup):
        project = setup["project"]
        sequences = dict(Issue.all_objects.filter(project=project).values_list("id", "sequence_id"))
        before = row_counts(project.id)

        plan = plan_project_move(project, target)
        assert plan.problems == []
        assert plan.links_cut == {"relations": 1, "blockers": 0, "parents": 1, "on_hold_for": 0}

        report = execute_project_move(plan, actor=create_user)

        project.refresh_from_db()
        assert project.workspace_id == target.id
        assert stale_rows(project.id) == {}
        assert report["links_cut"] == {"relations": 1, "parents": 1}

        # same rows, same numbers: only the relation to the item left behind is gone, one label copied
        after = row_counts(project.id)
        assert after.pop("issue_relations", 0) == before.pop("issue_relations") - 1
        assert after.pop("labels") == before.pop("labels") + 1
        assert after == before
        assert dict(Issue.all_objects.filter(project=project).values_list("id", "sequence_id")) == sequences
        assert Issue.all_objects.get(pk=setup["gone"].pk).workspace_id == target.id

        # links to the project that stays behind are cut on both sides
        assert Issue.objects.get(pk=setup["child_of_outside"].pk).parent_id is None
        assert Issue.objects.get(pk=setup["second"].pk).parent_id == setup["first"].id
        assert setup["outside"].__class__.objects.get(pk=setup["outside"].pk).workspace_id == workspace.id

        # workspace label became a project label, the original stays in the source workspace
        copy = Label.objects.get(project=project, name="Org-wide")
        assert copy.workspace_id == target.id
        assert IssueLabel.objects.filter(issue=setup["first"]).count() == 2
        assert Label.objects.get(pk=setup["workspace_label"].pk).workspace_id == workspace.id

        # workspace-level rows tied to the project
        assert IssueType.objects.get(pk=setup["task_type"].pk).workspace_id == target.id
        assert Page.objects.get(pk=setup["page"].pk).workspace_id == target.id
        assert PageLog.objects.get(page=setup["page"]).workspace_id == target.id
        assert FileAsset.objects.get(page=setup["page"]).workspace_id == target.id
        favorite = UserFavorite.objects.get(entity_identifier=project.id)
        assert (favorite.workspace_id, favorite.parent_id) == (target.id, None)

        # members came along with their roles
        roles = dict(WorkspaceMember.objects.filter(workspace=target).values_list("member__email", "role"))
        assert roles["mate@example.com"] == 15
        assert roles["boss@example.com"] == 20
        assert roles["guest@example.com"] == 5
        assert roles["reviewer@example.com"] == 15
        assert "leaver@example.com" not in roles  # had left the source workspace already
        assert ProjectMember.objects.filter(project=project).count() == 4
        assert Profile.objects.get(user=setup["teammate"]).last_workspace_id == target.id

        # timesheets: activity and hours move; this project's approval joins the person's week in the target
        assert TimesheetActivity.objects.get(pk=setup["activity"].pk).workspace_id == target.id
        assert IssueWorkLog.objects.get(issue=setup["first"]).workspace_id == target.id
        assert IssueWorkLog.objects.get(issue=setup["outside"]).workspace_id == workspace.id
        moved = TimesheetItemApproval.objects.get(issue=setup["first"])
        assert moved.workspace_id == target.id
        assert (moved.week.workspace_id, moved.week.member_id, moved.week.status) == (
            target.id,
            create_user.id,
            "submitted",
        )
        assert moved.week.week_start == setup["week"].week_start
        stayed = TimesheetItemApproval.objects.get(issue=setup["outside"])
        assert stayed.week_id == setup["week"].id and stayed.week.workspace_id == workspace.id
        assert report["timesheet_weeks_rehomed"] == 1

        # the other project is untouched
        assert Project.objects.get(pk=setup["other"].pk).workspace_id == workspace.id

    @pytest.mark.django_db
    def test_reactivates_a_former_member(self, workspace, target, create_user, setup):
        WorkspaceMember.objects.create(workspace=target, member=setup["teammate"], role=5, is_active=False)

        execute_project_move(plan_project_move(setup["project"], target), actor=create_user)

        row = WorkspaceMember.objects.get(workspace=target, member=setup["teammate"])
        assert (row.is_active, row.role) == (True, 15)

    @pytest.mark.django_db
    def test_refuses_when_identifier_is_taken(self, workspace, target, create_user, setup):
        _project(target, create_user, "Something else", "UEI")
        before = row_counts(setup["project"].id)

        plan = plan_project_move(setup["project"], target)
        assert any("identifier UEI is taken" in p for p in plan.problems)
        with pytest.raises(ProjectMoveError):
            execute_project_move(plan, actor=create_user)

        assert Project.objects.get(pk=setup["project"].pk).workspace_id == workspace.id
        assert row_counts(setup["project"].id) == before

    @pytest.mark.django_db
    def test_refuses_pages_shared_with_another_project(self, workspace, target, create_user, setup):
        ProjectPage.objects.create(workspace=workspace, project=setup["other"], page=setup["page"])

        plan = plan_project_move(setup["project"], target)

        assert any("page(s) are also in other projects" in p for p in plan.problems)
        with pytest.raises(ProjectMoveError):
            execute_project_move(plan, actor=create_user)
