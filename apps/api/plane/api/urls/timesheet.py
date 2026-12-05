# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Timesheets over the public API (API key). Same paths and behaviour as the web app's /api/ routes."""

from django.urls import path

from plane.api.views import (
    TimesheetActivityAPIEndpoint,
    TimesheetProjectSettingAPIEndpoint,
    TimesheetReportAPIEndpoint,
    TimesheetReviewAPIEndpoint,
    TimesheetSubmitAPIEndpoint,
    TimesheetSummaryAPIEndpoint,
    TimesheetWeekAPIEndpoint,
    WorkItemWorkLogAPIEndpoint,
)

urlpatterns = [
    path(
        "workspaces/<str:slug>/timesheets/week/",
        TimesheetWeekAPIEndpoint.as_view(http_method_names=["get", "put"]),
        name="api-timesheet-week",
    ),
    path(
        "workspaces/<str:slug>/timesheets/week/submit/",
        TimesheetSubmitAPIEndpoint.as_view(http_method_names=["post"]),
        name="api-timesheet-submit",
    ),
    path(
        "workspaces/<str:slug>/timesheets/review/",
        TimesheetReviewAPIEndpoint.as_view(http_method_names=["get", "post"]),
        name="api-timesheet-review",
    ),
    path(
        "workspaces/<str:slug>/timesheets/report/",
        TimesheetReportAPIEndpoint.as_view(http_method_names=["get"]),
        name="api-timesheet-report",
    ),
    path(
        "workspaces/<str:slug>/timesheets/summary/",
        TimesheetSummaryAPIEndpoint.as_view(http_method_names=["get", "post"]),
        name="api-timesheet-summary",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/timesheets/activities/",
        TimesheetActivityAPIEndpoint.as_view(http_method_names=["get", "post"]),
        name="api-timesheet-activities",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/timesheets/activities/<uuid:pk>/",
        TimesheetActivityAPIEndpoint.as_view(http_method_names=["patch", "delete"]),
        name="api-timesheet-activity",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/timesheets/osi/",
        TimesheetProjectSettingAPIEndpoint.as_view(http_method_names=["get", "put"]),
        name="api-timesheet-osi",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:issue_id>/work-logs/",
        WorkItemWorkLogAPIEndpoint.as_view(http_method_names=["get", "post"]),
        name="api-work-item-work-logs",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/issues/<uuid:issue_id>/work-logs/",
        WorkItemWorkLogAPIEndpoint.as_view(http_method_names=["get", "post"]),
        name="api-issue-work-logs",
    ),
]
