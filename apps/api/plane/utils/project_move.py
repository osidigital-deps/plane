# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Move a whole project, with everything in it, to another workspace (fork admin utility).

Unlike moving single work items (plane/utils/issue_move.py), nothing is renumbered or remapped: the
project keeps its id, identifier, sequence ids, states, labels, cycles, modules, views, pages,
estimates, intake, work item types, timesheets and history. What changes is the workspace every row
belongs to.

* Every model with both a project and a workspace foreign key is found through `django.apps`, so a
  model added later is moved without touching this file. Soft-deleted rows move too.
* Workspace-level rows that belong to the project are moved explicitly: its pages (through
  `ProjectPage`) with their logs, versions and labels, its work item types (through
  `ProjectIssueType`), the project cover and page assets, and favorites, recent visits and
  notifications that point at the project or its pages.
* Workspace labels (not tied to a project) used by the project's work items, drafts or pages are
  copied into the project as project labels, since the old ones stay behind.
* Links to work items in other projects (relations, blockers, parent, "on hold for") cannot cross
  workspaces, so they are removed. The plan lists how many.
* Active project members, and the leads, reviewers and assignees of its work items who are still in
  the source workspace, are added to the target workspace if they are not in it: as admin if they are
  an admin of the source workspace, as guest if they are a guest there, otherwise as member.
* Timesheets: activities, work logs and item approvals carry a project key and move. A week is one
  person's week in one workspace, so the project's item approvals join that person's week in the target
  (created with the same status if missing); the source week keeps their other hours.

Run it from a Django shell:

    from plane.utils.project_move import plan_project_move, execute_project_move
    plan = plan_project_move(project, target_workspace)
    print(plan.summary())          # nothing written yet
    report = execute_project_move(plan, actor=user)

`execute_project_move` refuses a plan with problems (identifier or name taken in the target, pages
or work item types shared with other projects) and re-checks them inside its transaction.
"""

# Python imports
import logging
from dataclasses import dataclass, field

# Django imports
from django.apps import apps
from django.db import connection, transaction
from django.db.models import Q
from django.utils import timezone

# Module imports
from plane.db.models import (
    DraftIssueLabel,
    FileAsset,
    Issue,
    IssueAssignee,
    IssueBlocker,
    IssueMoveRecord,
    IssueRelation,
    IssueType,
    Label,
    Notification,
    Page,
    PageLabel,
    PageLog,
    PageVersion,
    Profile,
    Project,
    ProjectIdentifier,
    ProjectIssueType,
    ProjectMember,
    ProjectPage,
    TimesheetItemApproval,
    TimesheetWeek,
    UserFavorite,
    UserRecentVisit,
    Workspace,
    WorkspaceMember,
)
from plane.db.models.issue import IssueLabel
from plane.utils.uuid import convert_uuid_to_integer

logger = logging.getLogger("plane.api")

ADMIN_ROLE = 20
MEMBER_ROLE = 15
GUEST_ROLE = 5


class ProjectMoveError(Exception):
    pass


def _rows(model):
    """Every row, soft-deleted ones included."""
    return model._base_manager.all()


def project_scoped_models():
    """(model, project field attnames, workspace field attname) for every model with both keys."""
    found = []
    for model in apps.get_models():
        if model._meta.proxy or not model._meta.managed or model is Project:
            continue
        project_fields, workspace_fields = [], []
        for f in model._meta.concrete_fields:
            if not f.is_relation:
                continue
            if f.related_model is Project:
                project_fields.append(f.attname)
            elif f.related_model is Workspace:
                workspace_fields.append(f.attname)
        if project_fields and len(workspace_fields) == 1:
            found.append((model, project_fields, workspace_fields[0]))
    return found


def _project_q(project_fields, project_id):
    q = Q()
    for name in project_fields:
        q |= Q(**{name: project_id})
    return q


@dataclass
class ProjectMovePlan:
    project: Project
    source: Workspace
    target: Workspace
    issue_ids: set = field(default_factory=set)
    page_ids: set = field(default_factory=set)
    issue_type_ids: set = field(default_factory=set)
    workspace_label_ids: set = field(default_factory=set)  # source workspace labels to copy into the project
    members_to_add: dict = field(default_factory=dict)  # user id -> workspace role
    members_to_reactivate: dict = field(default_factory=dict)  # WorkspaceMember id -> workspace role
    links_cut: dict = field(default_factory=dict)  # what is removed -> count
    timesheet_weeks: int = 0  # people's weeks in the source with hours approved on this project
    counts: dict = field(default_factory=dict)  # table -> rows for the project, before the move
    problems: list = field(default_factory=list)  # reasons the move cannot run

    def summary(self):
        return {
            "project": f"{self.project.identifier} {self.project.name} ({self.project.id})",
            "from": self.source.slug,
            "to": self.target.slug,
            "work_items": len(self.issue_ids),
            "pages": len(self.page_ids),
            "work_item_types": len(self.issue_type_ids),
            "workspace_labels_copied": len(self.workspace_label_ids),
            "members_added": len(self.members_to_add),
            "members_reactivated": len(self.members_to_reactivate),
            "links_cut": {k: v for k, v in self.links_cut.items() if v},
            "timesheet_weeks": self.timesheet_weeks,
            "problems": self.problems,
        }


def row_counts(project_id):
    """Rows per table that belong to the project, soft-deleted included."""
    counts = {}
    for model, project_fields, _ in project_scoped_models():
        n = _rows(model).filter(_project_q(project_fields, project_id)).count()
        if n:
            counts[model._meta.db_table] = n
    return counts


def _workspace_role(source_role):
    if source_role is not None and source_role >= ADMIN_ROLE:
        return ADMIN_ROLE
    if source_role == GUEST_ROLE:
        return GUEST_ROLE
    return MEMBER_ROLE


def _people_on_items(plan):
    """Leads, reviewers and assignees of the project's live work items."""
    issues = Issue.objects.filter(project_id=plan.project.id)
    people = set(issues.exclude(lead_id__isnull=True).values_list("lead_id", flat=True))
    people |= set(issues.exclude(reviewer_id__isnull=True).values_list("reviewer_id", flat=True))
    people |= set(
        IssueAssignee.objects.filter(project_id=plan.project.id, issue__deleted_at__isnull=True).values_list(
            "assignee_id", flat=True
        )
    )
    return people


def _plan_members(plan):
    member_ids = set(
        ProjectMember.objects.filter(project=plan.project, is_active=True, member__is_bot=False).values_list(
            "member_id", flat=True
        )
    )
    # Leads, reviewers and assignees must be able to open the project in the target too; people who had
    # already left the source workspace stay out.
    on_items = _people_on_items(plan) - member_ids
    member_ids |= set(
        WorkspaceMember.objects.filter(
            workspace=plan.source, member_id__in=on_items, is_active=True, member__is_bot=False
        ).values_list("member_id", flat=True)
    )
    source_roles = dict(
        WorkspaceMember.objects.filter(workspace=plan.source, member_id__in=member_ids).values_list("member_id", "role")
    )
    existing = {
        row.member_id: row for row in WorkspaceMember.objects.filter(workspace=plan.target, member_id__in=member_ids)
    }
    for user_id in member_ids:
        role = _workspace_role(source_roles.get(user_id))
        row = existing.get(user_id)
        if row is None:
            plan.members_to_add[user_id] = role
        elif not row.is_active:
            plan.members_to_reactivate[row.id] = max(row.role, role)


def _plan_pages(plan):
    page_ids = set(_rows(ProjectPage).filter(project_id=plan.project.id).values_list("page_id", flat=True))
    shared = set(
        ProjectPage.objects.filter(page_id__in=page_ids)
        .exclude(project_id=plan.project.id)
        .values_list("page_id", flat=True)
    )
    if shared:
        plan.problems.append(f"{len(shared)} page(s) are also in other projects: {sorted(map(str, shared))}")
    plan.page_ids = page_ids - shared


def _plan_issue_types(plan):
    linked = set(_rows(ProjectIssueType).filter(project_id=plan.project.id).values_list("issue_type_id", flat=True))
    used = set(_rows(Issue).filter(project_id=plan.project.id, type_id__isnull=False).values_list("type_id", flat=True))
    type_ids = linked | used
    elsewhere = set(
        ProjectIssueType.objects.filter(issue_type_id__in=type_ids)
        .exclude(project_id=plan.project.id)
        .values_list("issue_type_id", flat=True)
    ) | set(
        Issue.objects.filter(type_id__in=type_ids).exclude(project_id=plan.project.id).values_list("type_id", flat=True)
    )
    if elsewhere:
        plan.problems.append(f"{len(elsewhere)} work item type(s) are also used by other projects")
    plan.issue_type_ids = type_ids


def _plan_labels(plan):
    used = set(_rows(IssueLabel).filter(project_id=plan.project.id).values_list("label_id", flat=True))
    used |= set(_rows(DraftIssueLabel).filter(project_id=plan.project.id).values_list("label_id", flat=True))
    used |= set(_rows(PageLabel).filter(page_id__in=plan.page_ids).values_list("label_id", flat=True))
    used |= set(
        _rows(Label).filter(project_id=plan.project.id, parent_id__isnull=False).values_list("parent_id", flat=True)
    )
    plan.workspace_label_ids = set(
        _rows(Label).filter(id__in=used, project_id__isnull=True).values_list("id", flat=True)
    )


def _outside_links(plan):
    ids = plan.issue_ids
    return {
        "relations": _rows(IssueRelation).filter(Q(issue_id__in=ids) ^ Q(related_issue_id__in=ids)),
        "blockers": _rows(IssueBlocker).filter(Q(block_id__in=ids) ^ Q(blocked_by_id__in=ids)),
        "parents": _rows(Issue).filter(
            (Q(id__in=ids) & Q(parent_id__isnull=False) & ~Q(parent_id__in=ids))
            | (Q(parent_id__in=ids) & ~Q(id__in=ids))
        ),
        "on_hold_for": _rows(Issue).filter(
            (Q(id__in=ids) & Q(held_for_id__isnull=False) & ~Q(held_for_id__in=ids))
            | (Q(held_for_id__in=ids) & ~Q(id__in=ids))
        ),
    }


def _check_conflicts(plan):
    project, target = plan.project, plan.target
    if plan.source.id == target.id:
        plan.problems.append("the project is already in the target workspace")
        return
    if Project.objects.filter(workspace=target, identifier__iexact=project.identifier).exists():
        plan.problems.append(f"identifier {project.identifier} is taken in {target.slug}")
    if (
        ProjectIdentifier.objects.filter(workspace=target, name__iexact=project.identifier)
        .exclude(project_id=project.id)
        .exists()
    ):
        plan.problems.append(f"identifier {project.identifier} is reserved in {target.slug}")
    if Project.objects.filter(workspace=target, name__iexact=project.name).exists():
        plan.problems.append(f"a project named {project.name} already exists in {target.slug}")
    if _rows(IssueMoveRecord).filter(workspace=target, project_identifier__iexact=project.identifier).exists():
        plan.problems.append(f"{target.slug} has move records for identifier {project.identifier}")


def plan_project_move(project, target):
    """Work out the move without writing anything."""
    project = Project.all_objects.select_related("workspace").get(pk=project.pk)
    plan = ProjectMovePlan(project=project, source=project.workspace, target=target)
    plan.issue_ids = set(_rows(Issue).filter(project_id=project.id).values_list("id", flat=True))
    _check_conflicts(plan)
    _plan_pages(plan)
    _plan_issue_types(plan)
    _plan_labels(plan)
    _plan_members(plan)
    plan.links_cut = {name: qs.count() for name, qs in _outside_links(plan).items()}
    plan.timesheet_weeks = len(_weeks_to_rehome(plan))
    plan.counts = row_counts(project.id)
    return plan


def _copy_workspace_labels(plan, actor):
    """Give the project its own copy of each workspace label it uses, and point every use at it."""
    project = plan.project
    label_map = {}
    for label in _rows(Label).filter(id__in=plan.workspace_label_ids):
        copy = Label.objects.filter(project=project, name__iexact=label.name).first()
        if copy is None:
            copy = Label.objects.create(
                name=label.name,
                color=label.color,
                description=label.description,
                project=project,
                workspace_id=project.workspace_id,
                created_by=actor,
                updated_by=actor,
            )
        label_map[label.id] = copy.id

    for model, scope in (
        (IssueLabel, Q(project_id=project.id)),
        (DraftIssueLabel, Q(project_id=project.id)),
        (PageLabel, Q(page_id__in=plan.page_ids)),
    ):
        owner = "page_id" if model is PageLabel else ("draft_issue_id" if model is DraftIssueLabel else "issue_id")
        live = set(
            _rows(model)
            .filter(scope, deleted_at__isnull=True)
            .exclude(label_id__in=label_map)
            .values_list(owner, "label_id")
        )
        for row in _rows(model).filter(scope, label_id__in=label_map).order_by("created_at"):
            new_label = label_map[row.label_id]
            key = (getattr(row, owner), new_label)
            if row.deleted_at is None and key in live:
                _rows(model).filter(pk=row.pk).delete()  # already has the project label
                continue
            if row.deleted_at is None:
                live.add(key)
            _rows(model).filter(pk=row.pk).update(label_id=new_label)

    _rows(Label).filter(project_id=project.id, parent_id__in=label_map).exclude(id__in=label_map.values()).update(
        parent_id=None
    )
    for old, new in label_map.items():
        _rows(Label).filter(project_id=project.id, parent_id=old).update(parent_id=new)
    return len(label_map)


def _cut_outside_links(plan):
    cut = {}
    for name, qs in _outside_links(plan).items():
        if name == "parents":
            ids = plan.issue_ids
            cut[name] = qs.count()
            _rows(Issue).filter(id__in=ids).exclude(parent_id__in=ids).update(parent_id=None)
            _rows(Issue).filter(parent_id__in=ids).exclude(id__in=ids).update(parent_id=None)
        elif name == "on_hold_for":
            ids = plan.issue_ids
            cut[name] = qs.count()
            _rows(Issue).filter(id__in=ids).exclude(held_for_id__in=ids).update(held_for_id=None)
            _rows(Issue).filter(held_for_id__in=ids).exclude(id__in=ids).update(held_for_id=None)
        else:
            cut[name] = qs.count()
            qs.delete()  # cannot point across workspaces
    return cut


def _add_members(plan, actor):
    now = timezone.now()
    WorkspaceMember.objects.bulk_create(
        [
            WorkspaceMember(workspace=plan.target, member_id=user_id, role=role, created_by=actor, updated_by=actor)
            for user_id, role in plan.members_to_add.items()
        ],
        ignore_conflicts=True,
    )
    for row_id, role in plan.members_to_reactivate.items():
        WorkspaceMember.objects.filter(pk=row_id).update(is_active=True, role=role, updated_at=now, updated_by=actor)


def _move_workspace_rows(plan):
    """Workspace-level rows that belong to the project but have no project key."""
    project, target = plan.project, plan.target
    pages = plan.page_ids
    _rows(Page).filter(id__in=pages).update(workspace_id=target.id)
    _rows(Page).filter(id__in=pages).exclude(parent_id__in=pages).exclude(parent_id__isnull=True).update(parent_id=None)
    for model in (PageLog, PageVersion, PageLabel):
        _rows(model).filter(page_id__in=pages).update(workspace_id=target.id)
    _rows(IssueType).filter(id__in=plan.issue_type_ids).update(workspace_id=target.id)

    entity_ids = [str(project.id)] + [str(p) for p in pages]
    asset_q = Q(page_id__in=pages) | Q(entity_identifier__in=entity_ids)
    if project.cover_image_asset_id:
        asset_q |= Q(id=project.cover_image_asset_id)
    _rows(FileAsset).filter(asset_q).update(workspace_id=target.id)

    entity_uuids = [project.id] + list(pages)
    for model in (Notification, UserFavorite, UserRecentVisit):
        _rows(model).filter(entity_identifier__in=entity_uuids).update(workspace_id=target.id)


def _weeks_to_rehome(plan):
    week_ids = _rows(TimesheetItemApproval).filter(project_id=plan.project.id).values("week_id")
    return list(TimesheetWeek.objects.filter(id__in=week_ids).exclude(workspace_id=plan.target.id))


def _move_timesheets(plan, actor):
    """A timesheet week is one person's week in one workspace. The project's item approvals join that person's
    week in the target workspace (made with the same status if they have none); the source week keeps the
    rest of their hours. Activities and work logs carry a project key and move with the project."""
    _rows(TimesheetWeek).filter(project_id=plan.project.id).update(project_id=None)  # unused since 0131
    moved = 0
    for week in _weeks_to_rehome(plan):
        twin = TimesheetWeek.objects.filter(
            workspace_id=plan.target.id, member_id=week.member_id, week_start=week.week_start
        ).first()
        if twin is None:
            twin = TimesheetWeek.objects.create(
                workspace_id=plan.target.id,
                member_id=week.member_id,
                week_start=week.week_start,
                status=week.status,
                submitted_at=week.submitted_at,
                reviewed_by_id=week.reviewed_by_id,
                reviewed_at=week.reviewed_at,
                review_note=week.review_note,
                created_by=actor,
                updated_by=actor,
            )
        _rows(TimesheetItemApproval).filter(project_id=plan.project.id, week_id=week.id).update(week_id=twin.id)
        moved += 1
    return moved


def _move_project_rows(plan):
    project_id, target_id = plan.project.id, plan.target.id
    moved = {}
    Project.all_objects.filter(pk=project_id).update(workspace_id=target_id, updated_at=timezone.now())
    for model, project_fields, workspace_field in project_scoped_models():
        n = _rows(model).filter(_project_q(project_fields, project_id)).update(**{workspace_field: target_id})
        if n:
            moved[model._meta.db_table] = n
    # Favorites moved into the target cannot sit in a folder left in the source workspace
    moved_favorites = _rows(UserFavorite).filter(workspace_id=target_id, parent__workspace_id=plan.source.id)
    moved_favorites.update(parent_id=None)
    return moved


def _repoint_last_workspace(plan):
    member_ids = list(
        ProjectMember.objects.filter(project=plan.project, is_active=True).values_list("member_id", flat=True)
    )
    return Profile.objects.filter(user_id__in=member_ids, last_workspace_id=plan.source.id).update(
        last_workspace_id=plan.target.id
    )


def _invalidate_caches(plan):
    try:
        from plane.utils.cache import invalidate_cache_directly

        for slug in (plan.source.slug, plan.target.slug):
            for path in ("labels", "estimates", "members"):
                invalidate_cache_directly(
                    path=f"/api/workspaces/{slug}/{path}/", url_params=False, user=False, multiple=True
                )
    except Exception:  # cache is an optimisation; a stale list expires on its own
        logger.exception("project move: cache invalidation failed")


def stale_rows(project_id):
    """Rows of the project that do not sit in the project's workspace. Empty after a good move."""
    project = Project.all_objects.get(pk=project_id)
    ws = project.workspace_id
    stale = {}
    for model, project_fields, workspace_field in project_scoped_models():
        n = (
            _rows(model)
            .filter(_project_q(project_fields, project_id))
            .exclude(**{workspace_field: ws})
            .exclude(**{f"{workspace_field}__isnull": True})
            .count()
        )
        if n:
            stale[model._meta.db_table] = n
    page_ids = set(_rows(ProjectPage).filter(project_id=project_id).values_list("page_id", flat=True))
    type_ids = set(_rows(ProjectIssueType).filter(project_id=project_id).values_list("issue_type_id", flat=True))
    checks = {
        "pages": _rows(Page).filter(id__in=page_ids),
        "page_logs": _rows(PageLog).filter(page_id__in=page_ids),
        "page_versions": _rows(PageVersion).filter(page_id__in=page_ids),
        "page_labels": _rows(PageLabel).filter(page_id__in=page_ids),
        "issue_types": _rows(IssueType).filter(id__in=type_ids),
        "timesheet_weeks": TimesheetWeek.objects.filter(
            id__in=TimesheetItemApproval.objects.filter(project_id=project_id).values("week_id")
        ),
    }
    for name, qs in checks.items():
        n = qs.exclude(workspace_id=ws).count()
        if n:
            stale[name] = n
    labels = (
        _rows(IssueLabel).filter(project_id=project_id).exclude(label__workspace_id=ws).count()
        + _rows(PageLabel).filter(page_id__in=page_ids).exclude(label__workspace_id=ws).count()
    )
    if labels:
        stale["labels_from_other_workspace"] = labels
    return stale


def execute_project_move(plan, actor=None):
    """Apply the plan in one transaction. Returns a report of what was moved."""
    if plan.problems:
        raise ProjectMoveError("; ".join(plan.problems))
    with transaction.atomic():
        with connection.cursor() as cursor:
            for ws in sorted([plan.source.id, plan.target.id], key=str):
                cursor.execute("SELECT pg_advisory_xact_lock(%s)", [convert_uuid_to_integer(ws)])
        # Re-check under the lock, from fresh rows
        fresh = plan_project_move(plan.project, plan.target)
        if fresh.problems:
            raise ProjectMoveError("; ".join(fresh.problems))
        if (
            Project.all_objects.filter(pk=plan.project.pk).values_list("workspace_id", flat=True).first()
            != plan.source.id
        ):
            raise ProjectMoveError("the project changed workspace since the plan was made")
        plan = fresh

        labels_copied = _copy_workspace_labels(plan, actor)
        links_cut = _cut_outside_links(plan)
        _add_members(plan, actor)
        _move_workspace_rows(plan)
        weeks = _move_timesheets(plan, actor)
        moved = _move_project_rows(plan)
        last_workspace = _repoint_last_workspace(plan)

        stale = stale_rows(plan.project.id)
        if stale:
            raise ProjectMoveError(f"rows left in the old workspace: {stale}")

    transaction.on_commit(lambda: _invalidate_caches(plan))
    return {
        "project": str(plan.project.id),
        "from": plan.source.slug,
        "to": plan.target.slug,
        "rows_moved": moved,
        "pages": len(plan.page_ids),
        "work_item_types": len(plan.issue_type_ids),
        "labels_copied": labels_copied,
        "links_cut": {k: v for k, v in links_cut.items() if v},
        "members_added": len(plan.members_to_add),
        "members_reactivated": len(plan.members_to_reactivate),
        "timesheet_weeks_rehomed": weeks,
        "last_workspace_repointed": last_workspace,
    }


def move_project(project, target, actor=None):
    """Plan and execute in one call."""
    return execute_project_move(plan_project_move(project, target), actor=actor)
