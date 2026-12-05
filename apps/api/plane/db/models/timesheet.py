# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Time logged against work items, and the weekly timesheets people submit (fork feature).

A timesheet week belongs to a person in a workspace and covers their hours on work items in every project
of it. Each work item's hours are approved separately (TimesheetItemApproval). Hours can be tagged with an
activity from the work item's project (TimesheetActivity), e.g. Discovery or Proposal for presales."""

# Django imports
from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models import Q

# Module imports
from .project import ProjectBaseModel
from .workspace import WorkspaceBaseModel

MINUTES_PER_DAY = 24 * 60

# the starting list a project admin can add for presales work
PRESALES_ACTIVITIES = [
    "Discovery",
    "Architecture & design",
    "POC / demo",
    "Proposal",
    "Estimation",
    "Meetings",
    "Other",
]


class TimesheetActivity(ProjectBaseModel):
    """A kind of work hours are logged as in a project, so reports show where the time goes."""

    name = models.CharField(max_length=255)
    sort_order = models.FloatField(default=65535)
    is_active = models.BooleanField(default=True)

    class Meta:
        verbose_name = "Timesheet Activity"
        verbose_name_plural = "Timesheet Activities"
        db_table = "timesheet_activities"
        ordering = ("sort_order", "name")
        constraints = [
            models.UniqueConstraint(
                fields=["project", "name"],
                condition=Q(deleted_at__isnull=True),
                name="timesheet_activity_unique_project_name",
            )
        ]

    def __str__(self):
        return self.name


class IssueWorkLog(ProjectBaseModel):
    """Minutes one person worked on one work item on one day, as one activity (or none).
    One row per (work item, person, day, activity)."""

    issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE, related_name="work_logs")
    member = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="work_logs")
    activity = models.ForeignKey(
        "db.TimesheetActivity", on_delete=models.SET_NULL, null=True, blank=True, related_name="work_logs"
    )
    day = models.DateField()
    minutes = models.PositiveIntegerField(validators=[MinValueValidator(1), MaxValueValidator(MINUTES_PER_DAY)])
    note = models.TextField(blank=True, default="")

    class Meta:
        verbose_name = "Work Item Work Log"
        verbose_name_plural = "Work Item Work Logs"
        db_table = "issue_work_logs"
        ordering = ("-day", "-created_at")
        constraints = [
            models.UniqueConstraint(
                fields=["issue", "member", "day", "activity"],
                condition=Q(deleted_at__isnull=True),
                nulls_distinct=False,
                name="issue_work_log_unique_issue_member_day_activity",
            )
        ]
        indexes = [
            models.Index(fields=["project", "day"], name="issue_work_log_project_day"),
            models.Index(fields=["member", "day"], name="issue_work_log_member_day"),
        ]

    def __str__(self):
        return f"{self.member_id} {self.issue_id} {self.day} {self.minutes}m"


class TimesheetWeek(WorkspaceBaseModel):
    """A person's week in a workspace: open for editing until submitted; approved once each work item's
    hours are. `project` is unused (weeks used to be per project)."""

    class Status(models.TextChoices):
        DRAFT = "draft", "Draft"
        SUBMITTED = "submitted", "Submitted"
        APPROVED = "approved", "Approved"
        REJECTED = "rejected", "Sent back"

    member = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="timesheet_weeks")
    week_start = models.DateField(help_text="Monday of the week")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    submitted_at = models.DateTimeField(null=True, blank=True)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_note = models.TextField(blank=True, default="")

    class Meta:
        verbose_name = "Timesheet Week"
        verbose_name_plural = "Timesheet Weeks"
        db_table = "timesheet_weeks"
        ordering = ("-week_start",)
        constraints = [
            models.UniqueConstraint(
                fields=["workspace", "member", "week_start"],
                condition=Q(deleted_at__isnull=True),
                name="timesheet_week_unique_workspace_member_week",
            )
        ]

    @property
    def is_locked(self):
        return self.status in (self.Status.SUBMITTED, self.Status.APPROVED)

    def __str__(self):
        return f"{self.member_id} {self.week_start} {self.status}"


class TimesheetItemApproval(ProjectBaseModel):
    """One work item's hours in a submitted week, approved or sent back by that item's lead or a lead of
    one of its modules (project admins can always act). The week is approved once every item is."""

    class Status(models.TextChoices):
        SUBMITTED = "submitted", "Submitted"
        APPROVED = "approved", "Approved"
        REJECTED = "rejected", "Sent back"

    week = models.ForeignKey("db.TimesheetWeek", on_delete=models.CASCADE, related_name="item_approvals")
    issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE, related_name="timesheet_approvals")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.SUBMITTED)
    # the minutes that were approved; if the person changes them later the item needs approving again
    minutes = models.PositiveIntegerField(default=0)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    note = models.TextField(blank=True, default="")

    class Meta:
        verbose_name = "Timesheet Item Approval"
        verbose_name_plural = "Timesheet Item Approvals"
        db_table = "timesheet_item_approvals"
        ordering = ("week", "issue")
        constraints = [
            models.UniqueConstraint(
                fields=["week", "issue"],
                condition=Q(deleted_at__isnull=True),
                name="timesheet_item_approval_unique_week_issue",
            )
        ]

    def __str__(self):
        return f"{self.week_id} {self.issue_id} {self.status}"


class TimesheetProjectSetting(ProjectBaseModel):
    """How a project's hours are booked in OSI's own timesheet tool: the OSI project they go to (blank: the
    workspace default, e.g. OSI_DE Practice for presales) and, optionally, one OSI task for all of them
    (blank: taken from each entry's activity)."""

    osi_project = models.CharField(max_length=255, blank=True, default="")
    osi_task = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        verbose_name = "Timesheet Project Setting"
        verbose_name_plural = "Timesheet Project Settings"
        db_table = "timesheet_project_settings"
        constraints = [
            models.UniqueConstraint(
                fields=["project"],
                condition=Q(deleted_at__isnull=True),
                name="timesheet_project_setting_unique_project",
            )
        ]

    def __str__(self):
        return f"{self.project_id} {self.osi_project or '-'} {self.osi_task or '-'}"


class TimesheetWeekSummary(WorkspaceBaseModel):
    """The AI-written notes of a person's week, kept so the page doesn't ask again on every visit.
    `fingerprint` is a hash of the hours and work done they were written from: when it no longer matches,
    the notes are out of date and can be written again."""

    member = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="timesheet_summaries")
    week_start = models.DateField(help_text="Monday of the week")
    fingerprint = models.CharField(max_length=64)
    # "<row key>|<YYYY-MM-DD>" -> note
    notes = models.JSONField(default=dict)
    model = models.CharField(max_length=64, blank=True, default="")

    class Meta:
        verbose_name = "Timesheet Week Summary"
        verbose_name_plural = "Timesheet Week Summaries"
        db_table = "timesheet_week_summaries"
        constraints = [
            models.UniqueConstraint(
                fields=["workspace", "member", "week_start"],
                condition=Q(deleted_at__isnull=True),
                name="timesheet_week_summary_unique_workspace_member_week",
            )
        ]

    def __str__(self):
        return f"{self.member_id} {self.week_start}"
