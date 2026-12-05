# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Public API (API key), read-only: the fork's team workload, team metrics and DORA metrics.

Same views as the web app's Team workload and project metrics pages (plane.app.views.workload,
.issue.team_metrics, .issue.dora), reached with an API key.
"""

from plane.app.views.issue.dora import DoraMetricsEndpoint
from plane.app.views.issue.team_metrics import TeamMetricsEndpoint
from plane.app.views.workload import WorkloadEndpoint

from .app_reuse import ApiKeyAccess


class WorkloadAPIEndpoint(ApiKeyAccess, WorkloadEndpoint):
    pass


class TeamMetricsAPIEndpoint(ApiKeyAccess, TeamMetricsEndpoint):
    pass


class DoraMetricsAPIEndpoint(ApiKeyAccess, DoraMetricsEndpoint):
    pass
