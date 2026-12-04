# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Move work items to another project, in the same workspace or another one (fork feature).

A move takes the work item and all its sub-items. Everything project-scoped is remapped by name in
the target project (state, labels, type, custom properties); people stay only if they are members of
the target project; cycle, module and estimate are dropped. Comments, attachments, links, activity,
subscribers and reactions travel with the item. Each moved item gets a new ID in the target project
and an IssueMoveRecord so its old ID keeps resolving.

`plan_move` works out what would happen without writing anything (used for the preview), and
`execute_move` applies that plan in one transaction.
"""

# Python imports
from dataclasses import dataclass, field

# Django imports
from django.db import connection, models, transaction
from django.db.models import Q
from django.utils import timezone

# Module imports
from plane.db.models import (
    CommentReaction,
    CustomProperty,
    CustomPropertyOption,
    CustomPropertyValue,
    CycleIssue,
    FileAsset,
    IntakeIssue,
    Issue,
    IssueActivity,
    IssueAssignee,
    IssueBlocker,
    IssueComment,
    IssueDescriptionVersion,
    IssueLabel,
    IssueLink,
    IssueMention,
    IssueMoveRecord,
    IssueReaction,
    IssueRelation,
    IssueSequence,
    IssueSubscriber,
    IssueVersion,
    IssueVote,
    IssueWorkLog,
    Label,
    ModuleIssue,
    Notification,
    ProjectIssueType,
    ProjectMember,
    State,
    UserFavorite,
    UserRecentVisit,
)
from plane.db.models.issue import IssueAttachment
from plane.db.models.state import ON_HOLD_STATE_NAME
from plane.utils.uuid import convert_uuid_to_integer

# Roles that can be assigned work (guests cannot)
MEMBER_ROLE = 15

# Placeholder in a plan for the target's "On hold" state, which is created only when the move runs
HOLD = "create-on-hold"


def _all(model):
    """Manager that includes soft-deleted rows, so history moves along too."""
    return getattr(model, "all_objects", model._default_manager)


def _key(name):
    return (name or "").strip().lower()


def identifier(project, sequence_id):
    return f"{project.identifier}-{sequence_id}"


@dataclass
class MovePlan:
    root: Issue
    source: object  # Project
    target: object  # Project
    issues: list = field(default_factory=list)  # root first, then sub-items, all in the source project
    state_map: dict = field(default_factory=dict)  # source state id -> target State, HOLD, or None
    label_map: dict = field(default_factory=dict)  # source label id -> target Label, or a name to create
    type_map: dict = field(default_factory=dict)  # source type id -> target IssueType id or None
    members: set = field(default_factory=set)  # user ids allowed in the target project
    people_dropped: dict = field(default_factory=dict)  # user id -> display name
    property_map: dict = field(default_factory=dict)  # source property id -> target CustomProperty or None
    dropped: list = field(default_factory=list)  # human-readable notes for the preview

    @property
    def cross_workspace(self):
        return self.source.workspace_id != self.target.workspace_id

    @property
    def ids(self):
        return [issue.id for issue in self.issues]


def collect_tree(root):
    """The work item and every sub-item below it that lives in the same project."""
    issues = [root]
    seen = {root.id}
    frontier = [root.id]
    while frontier:
        children = list(
            Issue.objects.filter(parent_id__in=frontier, project_id=root.project_id)
            .exclude(id__in=seen)
            .order_by("sequence_id")
        )
        frontier = []
        for child in children:
            if child.id in seen:
                continue
            seen.add(child.id)
            issues.append(child)
            frontier.append(child.id)
    return issues


def _target_member_ids(target):
    return set(
        ProjectMember.objects.filter(project=target, is_active=True, role__gte=MEMBER_ROLE).values_list(
            "member_id", flat=True
        )
    )


def _plan_states(plan):
    target_states = list(State.objects.filter(project=plan.target).order_by("sequence"))
    by_name = {_key(s.name): s for s in target_states}
    default = next((s for s in target_states if s.default), target_states[0] if target_states else None)
    for issue in plan.issues:
        if issue.state_id in plan.state_map or issue.state_id is None:
            continue
        state = issue.state
        match = by_name.get(_key(state.name))
        if match is None and _key(state.name) == _key(ON_HOLD_STATE_NAME):
            plan.state_map[state.id] = HOLD  # created on move, so the hold is not lost
            continue
        if match is None:
            same_group = [s for s in target_states if s.group == state.group]
            match = next((s for s in same_group if s.default), same_group[0] if same_group else default)
        plan.state_map[state.id] = match


def _plan_labels(plan):
    label_ids = set(
        IssueLabel.objects.filter(issue_id__in=plan.ids, deleted_at__isnull=True).values_list("label_id", flat=True)
    )
    if not label_ids:
        return
    target_project_labels = {_key(lbl.name): lbl for lbl in Label.objects.filter(project=plan.target)}
    target_workspace_labels = {
        _key(lbl.name): lbl for lbl in Label.objects.filter(workspace_id=plan.target.workspace_id, project__isnull=True)
    }
    for label in Label.objects.filter(id__in=label_ids):
        if label.project_id is None and label.workspace_id == plan.target.workspace_id:
            plan.label_map[label.id] = label  # workspace-wide label, valid in the target too
            continue
        match = target_project_labels.get(_key(label.name)) or target_workspace_labels.get(_key(label.name))
        plan.label_map[label.id] = match if match else {"create": label.name, "color": label.color}


def _plan_types(plan):
    type_ids = {issue.type_id for issue in plan.issues if issue.type_id}
    if not type_ids:
        return
    if not plan.target.is_issue_type_enabled:
        for type_id in type_ids:
            plan.type_map[type_id] = None
        return
    links = list(ProjectIssueType.objects.filter(project=plan.target).select_related("issue_type"))
    by_name = {_key(link.issue_type.name): link.issue_type_id for link in links}
    default = next((link.issue_type_id for link in links if link.is_default), None)
    for issue in plan.issues:
        if issue.type_id and issue.type_id not in plan.type_map:
            plan.type_map[issue.type_id] = by_name.get(_key(issue.type.name), default)


def _plan_people(plan):
    plan.members = _target_member_ids(plan.target)
    assignees = IssueAssignee.objects.filter(issue_id__in=plan.ids, deleted_at__isnull=True).select_related("assignee")
    for row in assignees:
        if row.assignee_id not in plan.members:
            plan.people_dropped[row.assignee_id] = row.assignee.display_name
    for issue in plan.issues:
        if issue.lead_id and issue.lead_id not in plan.members:
            plan.people_dropped[issue.lead_id] = issue.lead.display_name
        if issue.reviewer_id and issue.reviewer_id not in plan.members:
            plan.people_dropped[issue.reviewer_id] = issue.reviewer.display_name


def _plan_properties(plan):
    values = CustomPropertyValue.objects.filter(issue_id__in=plan.ids).select_related("custom_property")
    source_props = {v.custom_property_id: v.custom_property for v in values}
    if not source_props:
        return
    target_props = {
        (_key(p.name), p.property_type): p for p in CustomProperty.objects.filter(project=plan.target, is_active=True)
    }
    for prop_id, prop in source_props.items():
        match = target_props.get((_key(prop.name), prop.property_type))
        plan.property_map[prop_id] = match
        if match is None:
            plan.dropped.append(f'custom property "{prop.name}"')


def _plan_notes(plan):
    ids = plan.ids
    if CycleIssue.objects.filter(issue_id__in=ids).exists():
        plan.dropped.append("cycle")
    if ModuleIssue.objects.filter(issue_id__in=ids).exists():
        plan.dropped.append("modules")
    if any(issue.estimate_point_id for issue in plan.issues):
        plan.dropped.append("estimate")
    if plan.root.parent_id:
        plan.dropped.append(f"parent {identifier(plan.root.parent.project, plan.root.parent.sequence_id)}")
    if plan.cross_workspace:
        outside = (
            IssueRelation.objects.filter(Q(issue_id__in=ids) | Q(related_issue_id__in=ids))
            .exclude(issue_id__in=ids, related_issue_id__in=ids)
            .count()
        )
        if outside:
            plan.dropped.append(f"{outside} relation{'s' if outside != 1 else ''} to other work items")
        if any(issue.held_for_id and issue.held_for_id not in ids for issue in plan.issues):
            plan.dropped.append('"on hold for" link')


def plan_move(root, target):
    """Work out the whole move without writing anything."""
    plan = MovePlan(root=root, source=root.project, target=target)
    plan.issues = collect_tree(root)
    _plan_states(plan)
    _plan_labels(plan)
    _plan_types(plan)
    _plan_people(plan)
    _plan_properties(plan)
    _plan_notes(plan)
    return plan


def preview(plan):
    """What the move modal shows."""
    root = plan.root
    target_state = plan.state_map.get(root.state_id)
    labels_created = sorted(
        {entry["create"] for entry in plan.label_map.values() if isinstance(entry, dict) and "create" in entry}
    )
    next_sequence = _last_sequence(plan.target) + 1
    return {
        "target": {
            "workspace_id": str(plan.target.workspace_id),
            "workspace_slug": plan.target.workspace.slug,
            "project_id": str(plan.target.id),
            "project_identifier": plan.target.identifier,
            "project_name": plan.target.name,
            "cross_workspace": plan.cross_workspace,
        },
        "work_item": identifier(plan.source, root.sequence_id),
        "new_identifier": identifier(plan.target, next_sequence),
        "items": len(plan.issues),
        "sub_items": len(plan.issues) - 1,
        "state": {
            "from": root.state.name if root.state_id else None,
            "to": ON_HOLD_STATE_NAME if target_state == HOLD else (target_state.name if target_state else None),
        },
        "labels_created": labels_created,
        "people_dropped": sorted(plan.people_dropped.values()),
        "dropped": plan.dropped,
    }


def _last_sequence(project):
    return IssueSequence.objects.filter(project=project).aggregate(largest=models.Max("sequence"))["largest"] or 0


def _resolve_states(plan):
    from plane.app.views.issue.team_metrics import ensure_hold_state

    for state_id, state in list(plan.state_map.items()):
        if state == HOLD:
            plan.state_map[state_id] = ensure_hold_state(plan.target.id, plan.target.workspace_id)


def _resolve_labels(plan, actor):
    for label_id, entry in list(plan.label_map.items()):
        if isinstance(entry, dict):
            plan.label_map[label_id] = Label.objects.create(
                name=entry["create"],
                color=entry.get("color") or "",
                project=plan.target,
                workspace_id=plan.target.workspace_id,
                created_by=actor,
                updated_by=actor,
            )


def _move_labels(plan):
    kept = set()
    for row in IssueLabel.objects.filter(issue_id__in=plan.ids):
        target_label = plan.label_map.get(row.label_id)
        if target_label is None or (row.issue_id, target_label.id) in kept:
            # two source labels can map onto one target label; keep a single row
            IssueLabel.objects.filter(pk=row.pk).delete()
            continue
        kept.add((row.issue_id, target_label.id))
        IssueLabel.objects.filter(pk=row.pk).update(
            label_id=target_label.id, project_id=plan.target.id, workspace_id=plan.target.workspace_id
        )
    # removed label rows are history; they follow the item but keep their old label
    _all(IssueLabel).filter(issue_id__in=plan.ids, deleted_at__isnull=False).update(
        project_id=plan.target.id, workspace_id=plan.target.workspace_id
    )


def _move_people(plan):
    IssueAssignee.objects.filter(issue_id__in=plan.ids).exclude(assignee_id__in=plan.members).delete()
    _all(IssueAssignee).filter(issue_id__in=plan.ids).update(
        project_id=plan.target.id, workspace_id=plan.target.workspace_id
    )
    # Subscribers who cannot see the target project would only get notifications they cannot open
    IssueSubscriber.objects.filter(issue_id__in=plan.ids).exclude(subscriber_id__in=plan.members).delete()


def _move_properties(plan):
    for value in CustomPropertyValue.objects.filter(issue_id__in=plan.ids):
        target_prop = plan.property_map.get(value.custom_property_id)
        drop = CustomPropertyValue.objects.filter(pk=value.pk)
        if target_prop is None:
            drop.delete()
            continue
        if value.value_option_id:
            option = CustomPropertyOption.objects.filter(
                custom_property=target_prop, name__iexact=value.value_option.name
            ).first()
            if option is None:
                drop.delete()
                continue
            value.value_option_id = option.id
        if value.value_user_id and value.value_user_id not in plan.members:
            drop.delete()
            continue
        value.custom_property_id = target_prop.id
        value.project_id = plan.target.id
        value.workspace_id = plan.target.workspace_id
        value.save()


def _move_relations(plan):
    ids = plan.ids
    if plan.cross_workspace:
        # Links to work items left behind cannot cross workspaces
        IssueRelation.objects.filter(Q(issue_id__in=ids) | Q(related_issue_id__in=ids)).exclude(
            issue_id__in=ids, related_issue_id__in=ids
        ).delete()
        IssueBlocker.objects.filter(Q(block_id__in=ids) | Q(blocked_by_id__in=ids)).exclude(
            block_id__in=ids, blocked_by_id__in=ids
        ).delete()
        Issue.objects.filter(held_for_id__in=ids).exclude(id__in=ids).update(held_for=None)
    _all(IssueRelation).filter(issue_id__in=ids).update(
        project_id=plan.target.id, workspace_id=plan.target.workspace_id
    )
    _all(IssueBlocker).filter(block_id__in=ids).update(project_id=plan.target.id, workspace_id=plan.target.workspace_id)


def _rehome_rows(plan):
    """Point everything that hangs off the moved work items at the target project."""
    ids = plan.ids
    target_fields = {"project_id": plan.target.id, "workspace_id": plan.target.workspace_id}
    for model in (
        IssueMention,
        IssueLink,
        IssueAttachment,
        IssueActivity,
        IssueComment,
        IssueSubscriber,
        IssueReaction,
        IssueVote,
        IssueVersion,
        IssueDescriptionVersion,
        IssueWorkLog,
    ):
        _all(model).filter(issue_id__in=ids).update(**target_fields)
    comment_ids = list(_all(IssueComment).filter(issue_id__in=ids).values_list("id", flat=True))
    _all(CommentReaction).filter(comment_id__in=comment_ids).update(**target_fields)
    entity_ids = [str(i) for i in ids] + [str(c) for c in comment_ids]
    _all(FileAsset).filter(Q(issue_id__in=ids) | Q(entity_identifier__in=entity_ids)).update(**target_fields)
    _all(Notification).filter(entity_identifier__in=ids).update(**target_fields)
    _all(UserFavorite).filter(entity_identifier__in=ids).update(**target_fields)
    _all(UserRecentVisit).filter(entity_identifier__in=ids).update(**target_fields)
    # Project-scoped memberships do not carry over
    CycleIssue.objects.filter(issue_id__in=ids).delete()
    ModuleIssue.objects.filter(issue_id__in=ids).delete()
    IntakeIssue.objects.filter(issue_id__in=ids).delete()


def execute_move(plan, actor):
    """Apply the plan. Returns the moved root work item, reloaded."""
    source, target = plan.source, plan.target
    ids = plan.ids
    with transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_xact_lock(%s)", [convert_uuid_to_integer(target.id)])

        _resolve_states(plan)
        _resolve_labels(plan, actor)

        epoch = int(timezone.now().timestamp())
        next_sequence = _last_sequence(target)
        sort_orders = {}
        for issue in plan.issues:
            next_sequence += 1
            old_id = identifier(source, issue.sequence_id)
            new_id = identifier(target, next_sequence)
            state = plan.state_map.get(issue.state_id) if issue.state_id else None
            if state is not None and state.id not in sort_orders:
                largest = Issue.objects.filter(project=target, state=state).aggregate(largest=models.Max("sort_order"))[
                    "largest"
                ]
                sort_orders[state.id] = (largest or 55535) + 10000
            elif state is not None:
                sort_orders[state.id] += 10000

            IssueMoveRecord.objects.create(
                issue=issue,
                workspace_id=source.workspace_id,
                project=source,
                project_identifier=source.identifier,
                sequence_id=issue.sequence_id,
                created_by=actor,
                updated_by=actor,
            )
            # Keep the old number reserved in the source project, free of the work item
            _all(IssueSequence).filter(issue_id=issue.id).update(issue=None)
            IssueSequence.objects.create(
                issue=issue,
                sequence=next_sequence,
                project=target,
                workspace_id=target.workspace_id,
                created_by=actor,
                updated_by=actor,
            )

            held_for = issue.held_for_id
            if plan.cross_workspace and held_for and held_for not in ids:
                held_for = None
            Issue.all_objects.filter(pk=issue.pk).update(
                project_id=target.id,
                workspace_id=target.workspace_id,
                sequence_id=next_sequence,
                state_id=state.id if state else None,
                sort_order=sort_orders[state.id] if state else issue.sort_order,
                parent_id=issue.parent_id if issue.id != plan.root.id else None,
                lead_id=issue.lead_id if issue.lead_id in plan.members else None,
                reviewer_id=issue.reviewer_id if issue.reviewer_id in plan.members else None,
                held_for_id=held_for,
                type_id=plan.type_map.get(issue.type_id) if issue.type_id else None,
                estimate_point_id=None,
                updated_by=actor,
                updated_at=timezone.now(),
            )

            IssueActivity.objects.create(
                issue_id=issue.id,
                actor=actor,
                verb="updated",
                field="project",
                old_value=old_id,
                new_value=new_id,
                old_identifier=source.id,
                new_identifier=target.id,
                comment=f"moved the work item from {old_id} to {new_id}",
                project_id=target.id,
                workspace_id=target.workspace_id,
                epoch=epoch,
            )

        _move_labels(plan)
        _move_people(plan)
        _move_properties(plan)
        _move_relations(plan)
        _rehome_rows(plan)

    return Issue.all_objects.select_related("project", "workspace").get(pk=plan.root.pk)
