# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.api.views import (
    CustomPropertyDetailAPIEndpoint,
    CustomPropertyListAPIEndpoint,
    WorkItemHoldAPIEndpoint,
    WorkItemMoveAPIEndpoint,
    WorkItemCustomPropertyValueAPIEndpoint,
    WorkItemTypeDetailAPIEndpoint,
    WorkItemTypeListAPIEndpoint,
)

urlpatterns = [
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-item-types/",
        WorkItemTypeListAPIEndpoint.as_view(http_method_names=["get", "post"]),
        name="work-item-types",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-item-types/<uuid:type_id>/",
        WorkItemTypeDetailAPIEndpoint.as_view(http_method_names=["get", "patch", "delete"]),
        name="work-item-type-detail",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/custom-properties/",
        CustomPropertyListAPIEndpoint.as_view(http_method_names=["get", "post"]),
        name="custom-properties",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/custom-properties/<uuid:property_id>/",
        CustomPropertyDetailAPIEndpoint.as_view(http_method_names=["patch", "delete"]),
        name="custom-property-detail",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:work_item_id>/custom-property-values/",
        WorkItemCustomPropertyValueAPIEndpoint.as_view(http_method_names=["get", "patch"]),
        name="work-item-custom-property-values",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/issues/<uuid:work_item_id>/custom-property-values/",
        WorkItemCustomPropertyValueAPIEndpoint.as_view(http_method_names=["get", "patch"]),
        name="issue-custom-property-values",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:issue_id>/hold/",
        WorkItemHoldAPIEndpoint.as_view(http_method_names=["post", "delete"]),
        name="work-items-hold",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:issue_id>/move/",
        WorkItemMoveAPIEndpoint.as_view(http_method_names=["get", "post"]),
        name="work-items-move",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/issues/<uuid:issue_id>/hold/",
        WorkItemHoldAPIEndpoint.as_view(http_method_names=["post", "delete"]),
        name="issues-hold",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/issues/<uuid:issue_id>/move/",
        WorkItemMoveAPIEndpoint.as_view(http_method_names=["get", "post"]),
        name="issues-move",
    ),
]
