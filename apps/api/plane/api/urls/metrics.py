# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Workload and metrics over the public API (API key), read-only. Same paths as the web app's /api/ routes."""

from django.urls import path

from plane.api.views import DoraMetricsAPIEndpoint, TeamMetricsAPIEndpoint, WorkloadAPIEndpoint

urlpatterns = [
    path(
        "workspaces/<str:slug>/workload/",
        WorkloadAPIEndpoint.as_view(http_method_names=["get"]),
        name="api-workload",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/team-metrics/",
        TeamMetricsAPIEndpoint.as_view(http_method_names=["get"]),
        name="api-team-metrics",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/dora-metrics/",
        DoraMetricsAPIEndpoint.as_view(http_method_names=["get"]),
        name="api-dora-metrics",
    ),
]
