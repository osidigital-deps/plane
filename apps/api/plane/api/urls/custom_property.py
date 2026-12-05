# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.api.views import (
    CustomPropertyListAPIEndpoint,
    WorkItemCustomPropertyValueAPIEndpoint,
    WorkItemTypeDetailAPIEndpoint,
    WorkItemTypeListAPIEndpoint,
)

urlpatterns = [
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-item-types/",
        WorkItemTypeListAPIEndpoint.as_view(http_method_names=["get"]),
        name="work-item-types",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-item-types/<uuid:type_id>/",
        WorkItemTypeDetailAPIEndpoint.as_view(http_method_names=["get"]),
        name="work-item-type-detail",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/custom-properties/",
        CustomPropertyListAPIEndpoint.as_view(http_method_names=["get"]),
        name="custom-properties",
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
]
