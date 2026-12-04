# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

# Django imports
from django.db import models

# Module imports
from .base import BaseModel


class IssueMoveRecord(BaseModel):
    """Where a work item used to live, so its old ID (e.g. DEPRE-15) keeps working after a move.

    One row per move. The row points at the work item itself, so an ID that was moved twice still
    resolves to wherever the item is now.
    """

    issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE, related_name="move_records")
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="issue_move_records")
    project = models.ForeignKey(
        "db.Project", on_delete=models.SET_NULL, null=True, blank=True, related_name="issue_move_records"
    )
    project_identifier = models.CharField(max_length=255)
    sequence_id = models.IntegerField()

    class Meta:
        verbose_name = "Work Item Move Record"
        verbose_name_plural = "Work Item Move Records"
        db_table = "issue_move_records"
        ordering = ("-created_at",)
        indexes = [
            models.Index(
                fields=["workspace", "project_identifier", "sequence_id"],
                name="issue_move_old_id_idx",
            ),
        ]

    def __str__(self):
        return f"{self.project_identifier}-{self.sequence_id} -> {self.issue_id}"
