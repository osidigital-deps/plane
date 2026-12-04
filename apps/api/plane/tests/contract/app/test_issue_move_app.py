# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for moving work items between projects and workspaces (fork feature)."""

import pytest
from rest_framework import status

from plane.db.models import (
    Cycle,
    CycleIssue,
    Issue,
    IssueActivity,
    IssueAssignee,
    IssueComment,
    IssueLabel,
    IssueMoveRecord,
    IssueRelation,
    IssueSubscriber,
    Label,
    Project,
    ProjectMember,
    State,
    User,
    Workspace,
    WorkspaceMember,
)


def _states(project):
    def make(name, group, default=False):
        return State.objects.create(
            name=name, project=project, workspace=project.workspace, group=group, default=default
        )

    return {
        "backlog": make("Backlog", "backlog", default=True),
        "doing": make("In Progress", "started"),
        "review": make("Review", "started"),
        "done": make("Done", "completed"),
    }


def _project(workspace, user, name, identifier, role=20):
    project = Project.objects.create(name=name, identifier=identifier, workspace=workspace)
    ProjectMember.objects.create(workspace=workspace, project=project, member=user, role=role, is_active=True)
    return project


@pytest.fixture
def source(workspace, create_user):
    project = _project(workspace, create_user, "Source", "SRC")
    return project, _states(project)


@pytest.fixture
def target(workspace, create_user):
    project = _project(workspace, create_user, "Target", "TGT")
    states = _states(project)
    State.objects.filter(pk=states["review"].pk).delete()  # no "Review" here, so it maps by group
    return project, states


@pytest.fixture
def other_workspace(create_user):
    ws = Workspace.objects.create(name="Other", owner=create_user, slug="other-ws")
    WorkspaceMember.objects.create(workspace=ws, member=create_user, role=20)
    project = _project(ws, create_user, "Elsewhere", "ELS")
    return ws, project, _states(project)


@pytest.fixture
def teammate(workspace, source):
    user = User.objects.create_user(email="mate@example.com", username="mate")
    WorkspaceMember.objects.create(workspace=workspace, member=user, role=15)
    ProjectMember.objects.create(workspace=workspace, project=source[0], member=user, role=15, is_active=True)
    return user


def _url(slug, project_id, issue_id):
    return f"/api/workspaces/{slug}/projects/{project_id}/issues/{issue_id}/move/"


def _issue(project, state, name="item", **extra):
    return Issue.objects.create(name=name, project=project, workspace=project.workspace, state=state, **extra)


@pytest.mark.contract
class TestMoveTargets:
    @pytest.mark.django_db
    def test_lists_projects_by_workspace_without_the_current_one(
        self, session_client, workspace, source, target, other_workspace
    ):
        issue = _issue(source[0], source[1]["backlog"])
        body = session_client.get(_url(workspace.slug, source[0].id, issue.id)).json()
        names = {ws["slug"]: [p["identifier"] for p in ws["projects"]] for ws in body["workspaces"]}
        assert names[workspace.slug] == ["TGT"]
        assert names["other-ws"] == ["ELS"]
        assert body["workspaces"][0]["is_current"] is True

    @pytest.mark.django_db
    def test_guest_in_target_cannot_move_there(self, session_client, workspace, create_user, source):
        guest_project = _project(workspace, create_user, "Guest", "GST", role=5)
        issue = _issue(source[0], source[1]["backlog"])
        url = _url(workspace.slug, source[0].id, issue.id)
        assert session_client.post(url, {"target_project_id": str(guest_project.id)}, format="json").status_code == 403
        same = session_client.post(url, {"target_project_id": str(source[0].id)}, format="json")
        assert same.status_code == 400


@pytest.mark.contract
class TestMoveWithinWorkspace:
    @pytest.mark.django_db
    def test_preview_explains_the_mapping(self, session_client, workspace, source, target, teammate):
        project, states = source
        bug = Label.objects.create(name="Bug", project=project, workspace=workspace, color="#f00")
        issue = _issue(project, states["review"], lead=teammate, reviewer=teammate)
        IssueLabel.objects.create(issue=issue, label=bug, project=project, workspace=workspace)
        cycle = Cycle.objects.create(name="C1", project=project, workspace=workspace, owned_by=project.workspace.owner)
        CycleIssue.objects.create(issue=issue, cycle=cycle, project=project, workspace=workspace)

        body = session_client.get(
            _url(workspace.slug, project.id, issue.id) + f"?target_project_id={target[0].id}"
        ).json()
        assert body["state"] == {"from": "Review", "to": "In Progress"}
        assert body["labels_created"] == ["Bug"]
        assert body["people_dropped"] == [teammate.display_name]
        assert "cycle" in body["dropped"]
        assert body["new_identifier"] == "TGT-1"
        assert body["target"]["cross_workspace"] is False
        # nothing was written
        issue.refresh_from_db()
        assert issue.project_id == project.id

    @pytest.mark.django_db
    def test_move_carries_the_item_and_its_history(
        self, session_client, workspace, create_user, source, target, teammate
    ):
        project, states = source
        tproject, tstates = target
        existing = _issue(tproject, tstates["backlog"], name="already there")  # TGT-1
        root = _issue(project, states["doing"], name="root", lead=create_user, reviewer=create_user)
        child = _issue(project, states["done"], name="child", parent=root)
        IssueAssignee.objects.create(issue=root, assignee=create_user, project=project, workspace=workspace)
        IssueAssignee.objects.create(issue=root, assignee=teammate, project=project, workspace=workspace)
        IssueSubscriber.objects.create(issue=root, subscriber=teammate, project=project, workspace=workspace)
        comment = IssueComment.objects.create(
            issue=root, project=project, workspace=workspace, comment_html="<p>hi</p>", actor=create_user
        )
        cycle = Cycle.objects.create(name="C1", project=project, workspace=workspace, owned_by=project.workspace.owner)
        CycleIssue.objects.create(issue=root, cycle=cycle, project=project, workspace=workspace)
        old_root_seq, old_child_seq = root.sequence_id, child.sequence_id

        response = session_client.post(
            _url(workspace.slug, project.id, root.id), {"target_project_id": str(tproject.id)}, format="json"
        )
        assert response.status_code == 200, response.content
        body = response.json()
        assert body["moved"] == 2
        assert body["identifier"] == f"TGT-{existing.sequence_id + 1}"

        root.refresh_from_db()
        child.refresh_from_db()
        assert root.project_id == tproject.id and child.project_id == tproject.id
        assert root.state_id == tstates["doing"].id  # matched by name
        assert child.state_id == tstates["done"].id
        assert child.parent_id == root.id  # the tree stays intact
        assert root.lead_id == create_user.id  # member of the target, so kept
        assert root.reviewer_id == create_user.id
        assert {root.sequence_id, child.sequence_id} == {existing.sequence_id + 1, existing.sequence_id + 2}

        assignees = set(IssueAssignee.objects.filter(issue=root).values_list("assignee_id", flat=True))
        assert assignees == {create_user.id}  # teammate is not in the target project
        assert not IssueSubscriber.objects.filter(issue=root, subscriber=teammate).exists()
        assert not CycleIssue.objects.filter(issue=root).exists()
        comment.refresh_from_db()
        assert comment.project_id == tproject.id

        moved = IssueActivity.objects.get(issue=root, field="project")
        assert moved.old_value == f"SRC-{old_root_seq}" and moved.new_value == body["identifier"]
        assert IssueMoveRecord.objects.filter(issue=child, sequence_id=old_child_seq).exists()

        # the old number stays taken in the source project
        newcomer = _issue(project, states["backlog"], name="new")
        assert newcomer.sequence_id > max(old_root_seq, old_child_seq)

    @pytest.mark.django_db
    def test_old_id_redirects_to_the_new_home(self, session_client, workspace, source, target):
        project, states = source
        issue = _issue(project, states["backlog"])
        old = issue.sequence_id
        session_client.post(
            _url(workspace.slug, project.id, issue.id), {"target_project_id": str(target[0].id)}, format="json"
        )
        response = session_client.get(f"/api/workspaces/{workspace.slug}/work-items/SRC-{old}/")
        assert response.status_code == status.HTTP_404_NOT_FOUND
        issue.refresh_from_db()
        assert response.json()["moved_to"] == {
            "workspace_slug": workspace.slug,
            "project_id": str(target[0].id),
            "project_identifier": "TGT",
            "sequence_id": issue.sequence_id,
            "issue_id": str(issue.id),
        }

    @pytest.mark.django_db
    def test_on_hold_survives_the_move(self, session_client, workspace, source, target):
        project, states = source
        hold = State.objects.create(name="On hold", project=project, workspace=workspace, group="unstarted")
        issue = _issue(project, hold)
        session_client.post(
            _url(workspace.slug, project.id, issue.id), {"target_project_id": str(target[0].id)}, format="json"
        )
        issue.refresh_from_db()
        assert issue.state.name == "On hold" and issue.state.project_id == target[0].id

    @pytest.mark.django_db
    def test_labels_and_type_are_matched_by_name(self, session_client, workspace, source, target):
        from plane.db.models import ProjectIssueType, ensure_default_issue_type

        project, states = source
        tproject, _ = target
        for p in (project, tproject):
            Project.objects.filter(pk=p.pk).update(is_issue_type_enabled=True)
            ensure_default_issue_type(p)
        tproject.refresh_from_db()
        source_bug = ProjectIssueType.objects.get(project=project, issue_type__name="Bug").issue_type
        target_bug = ProjectIssueType.objects.get(project=tproject, issue_type__name="Bug").issue_type
        assert source_bug.id != target_bug.id

        existing = Label.objects.create(name="bug", project=tproject, workspace=workspace)
        issue = _issue(project, states["backlog"], type=source_bug)
        for name in ("Bug", "UX"):
            label = Label.objects.create(name=name, project=project, workspace=workspace, color="#123456")
            IssueLabel.objects.create(issue=issue, label=label, project=project, workspace=workspace)

        response = session_client.post(
            _url(workspace.slug, project.id, issue.id), {"target_project_id": str(tproject.id)}, format="json"
        )
        assert response.status_code == 200, response.content
        issue.refresh_from_db()
        assert issue.type_id == target_bug.id
        labels = Label.objects.filter(label_issue__issue=issue, label_issue__deleted_at__isnull=True)
        assert {(lbl.name, lbl.project_id) for lbl in labels} == {("bug", tproject.id), ("UX", tproject.id)}
        assert existing in labels


@pytest.mark.contract
class TestMoveAcrossWorkspaces:
    @pytest.mark.django_db
    def test_links_to_items_left_behind_are_dropped(self, session_client, workspace, source, other_workspace):
        project, states = source
        ws, eproject, estates = other_workspace
        stays = _issue(project, states["doing"], name="stays")
        moving = _issue(project, states["backlog"], name="moving", held_for=stays)
        IssueRelation.objects.create(
            issue=moving, related_issue=stays, relation_type="relates_to", project=project, workspace=workspace
        )

        preview = session_client.get(
            _url(workspace.slug, project.id, moving.id) + f"?target_project_id={eproject.id}"
        ).json()
        assert preview["target"]["cross_workspace"] is True
        assert any("relation" in note for note in preview["dropped"])

        response = session_client.post(
            _url(workspace.slug, project.id, moving.id), {"target_project_id": str(eproject.id)}, format="json"
        )
        assert response.status_code == 200, response.content
        assert response.json()["workspace_slug"] == "other-ws"
        moving.refresh_from_db()
        assert moving.workspace_id == ws.id and moving.project_id == eproject.id
        assert moving.held_for_id is None
        assert not IssueRelation.objects.filter(issue=moving).exists()
        # a label-less, type-less item still lands in the matching state
        assert moving.state_id == estates["backlog"].id
