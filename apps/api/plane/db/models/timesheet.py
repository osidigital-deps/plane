# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Time logged against work items, and the weekly timesheets people submit (fork feature)."""

# Django imports
from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models import Q

# Module imports
from .project import ProjectBaseModel

MINUTES_PER_DAY = 24 * 60


class IssueWorkLog(ProjectBaseModel):
    """Minutes one person worked on one work item on one day. One row per (work item, person, day)."""

    issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE, related_name="work_logs")
    member = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="work_logs")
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
                fields=["issue", "member", "day"],
                condition=Q(deleted_at__isnull=True),
                name="issue_work_log_unique_issue_member_day",
            )
        ]
        indexes = [
            models.Index(fields=["project", "day"], name="issue_work_log_project_day"),
            models.Index(fields=["member", "day"], name="issue_work_log_member_day"),
        ]

    def __str__(self):
        return f"{self.member_id} {self.issue_id} {self.day} {self.minutes}m"


class TimesheetWeek(ProjectBaseModel):
    """A person's week in a project: open for editing until submitted, then approved or sent back."""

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
                fields=["project", "member", "week_start"],
                condition=Q(deleted_at__isnull=True),
                name="timesheet_week_unique_project_member_week",
            )
        ]

    @property
    def is_locked(self):
        return self.status in (self.Status.SUBMITTED, self.Status.APPROVED)

    def __str__(self):
        return f"{self.member_id} {self.week_start} {self.status}"
