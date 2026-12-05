# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Public API (API key): put a work item on hold or resume it, and move it to another project.

Same views as the web app (plane.app.views.issue.team_metrics.IssueHoldEndpoint and .move.IssueMoveEndpoint),
so the rules are the same: project admins and members only; a move needs edit rights in both projects.
"""

from plane.app.views.issue.move import IssueMoveEndpoint
from plane.app.views.issue.team_metrics import IssueHoldEndpoint

from .app_reuse import ApiKeyAccess


class WorkItemHoldAPIEndpoint(ApiKeyAccess, IssueHoldEndpoint):
    """POST {held_for_id?} puts the item in the project's On hold state; DELETE resumes it where it was."""


class WorkItemMoveAPIEndpoint(ApiKeyAccess, IssueMoveEndpoint):
    """GET lists target projects (or previews with ?target_project_id=); POST {target_project_id} moves it."""
