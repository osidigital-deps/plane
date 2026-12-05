# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Public API (API key) for the fork's work item types and custom properties.

The web app already has these under /api/ with session auth (plane.app.views.issue.type and .custom_property).
These endpoints expose the same data to API-key clients such as the Plane MCP server, reusing the app's
serializers and validation so both paths accept and return the same shapes.
"""

# Django imports
from django.db import transaction
from django.db.models import Q

# Third party imports
from rest_framework import status
from rest_framework.response import Response

# Module imports
from plane.app.permissions import ProjectEntityPermission
from plane.app.serializers import CustomPropertySerializer, IssueTypeSerializer
from plane.app.views.issue.custom_property import (
    CustomPropertyViewSet,
    IssueCustomPropertyValueEndpoint,
    _read_values,
)
from plane.app.views.issue.type import IssueTypeViewSet
from plane.db.models import CustomProperty, CustomPropertyValue, Issue, IssueType, Project, ensure_default_issue_type
from .app_reuse import ApiKeyAccess
from .base import BaseAPIView


class CustomPropertyAdminViewSet(ApiKeyAccess, CustomPropertyViewSet):
    """The web app's custom property admin (create, update, delete; project admins only) over an API key."""


class WorkItemTypeAdminViewSet(ApiKeyAccess, IssueTypeViewSet):
    """The web app's work item type admin (create, update, delete; project admins only) over an API key."""


def _delegate(viewset, action, request, **kwargs):
    """Hand a write to the app's admin view set, which applies its own validation and admin-only permission."""
    method = request.method.lower()
    return viewset.as_view({method: action})(request._request, **kwargs)


def _member_filter(request):
    """Only projects the API key's user is an active member of."""
    return {
        "project__project_projectmember__member": request.user,
        "project__project_projectmember__is_active": True,
    }


class WorkItemTypeListAPIEndpoint(BaseAPIView):
    """GET work item types enabled in a project (same list as the web app)."""

    permission_classes = [ProjectEntityPermission]
    use_read_replica = True

    def get_queryset(self):
        return (
            IssueType.objects.filter(
                workspace__slug=self.kwargs.get("slug"),
                project_issue_types__project_id=self.kwargs.get("project_id"),
                project_issue_types__deleted_at__isnull=True,
            )
            .distinct()
            .order_by("-is_default", "level", "name")
        )

    def get(self, request, slug, project_id):
        project = Project.objects.get(pk=project_id, workspace__slug=slug)
        if project.is_issue_type_enabled:
            ensure_default_issue_type(project)
        return Response(IssueTypeSerializer(self.get_queryset(), many=True).data, status=status.HTTP_200_OK)

    def post(self, request, slug, project_id):
        return _delegate(WorkItemTypeAdminViewSet, "create", request, slug=slug, project_id=project_id)


class WorkItemTypeDetailAPIEndpoint(WorkItemTypeListAPIEndpoint):
    """GET one work item type of a project."""

    def get(self, request, slug, project_id, type_id):
        issue_type = self.get_queryset().filter(pk=type_id).first()
        if issue_type is None:
            return Response({"error": "Work item type not found"}, status=status.HTTP_404_NOT_FOUND)
        return Response(IssueTypeSerializer(issue_type).data, status=status.HTTP_200_OK)

    def patch(self, request, slug, project_id, type_id):
        return _delegate(
            WorkItemTypeAdminViewSet, "partial_update", request, slug=slug, project_id=project_id, pk=type_id
        )

    def delete(self, request, slug, project_id, type_id):
        return _delegate(WorkItemTypeAdminViewSet, "destroy", request, slug=slug, project_id=project_id, pk=type_id)


class CustomPropertyListAPIEndpoint(BaseAPIView):
    """GET the custom property definitions of a project, with their options.

    ?type_id=<uuid> narrows to the properties that apply to that work item type (its own plus the project-wide ones).
    ?include_inactive=true also returns properties that were switched off.
    """

    permission_classes = [ProjectEntityPermission]
    use_read_replica = True

    def get(self, request, slug, project_id):
        queryset = CustomProperty.objects.filter(
            workspace__slug=slug, project_id=project_id, **_member_filter(request)
        ).prefetch_related("options")
        if request.query_params.get("include_inactive") != "true":
            queryset = queryset.filter(is_active=True)
        type_id = request.query_params.get("type_id")
        if type_id:
            queryset = queryset.filter(Q(issue_type_id=type_id) | Q(issue_type__isnull=True))
        return Response(CustomPropertySerializer(queryset.distinct(), many=True).data, status=status.HTTP_200_OK)

    def post(self, request, slug, project_id):
        return _delegate(CustomPropertyAdminViewSet, "create", request, slug=slug, project_id=project_id)


class CustomPropertyDetailAPIEndpoint(BaseAPIView):
    """PATCH or DELETE one custom property definition (project admins). Deleting removes its values too."""

    permission_classes = [ProjectEntityPermission]

    def patch(self, request, slug, project_id, property_id):
        return _delegate(
            CustomPropertyAdminViewSet, "partial_update", request, slug=slug, project_id=project_id, pk=property_id
        )

    def delete(self, request, slug, project_id, property_id):
        return _delegate(
            CustomPropertyAdminViewSet, "destroy", request, slug=slug, project_id=project_id, pk=property_id
        )


class WorkItemCustomPropertyValueAPIEndpoint(BaseAPIView):
    """GET and PATCH the custom property values of one work item.

    GET returns {"properties": [...definitions that apply...], "values": {property_id: value}}.
    PATCH takes {"values": {property_id: value}}; only the properties named are changed, null or [] clears one.
    Value shapes: text -> string, number -> number, select -> option id, multi_select -> [option ids],
    person -> user id (or [user ids] when the property allows several people).
    """

    permission_classes = [ProjectEntityPermission]

    def _issue(self, slug, project_id, work_item_id):
        return Issue.issue_objects.filter(pk=work_item_id, project_id=project_id, workspace__slug=slug).first()

    def _applicable(self, issue):
        return list(
            CustomProperty.objects.filter(project_id=issue.project_id, is_active=True)
            .filter(Q(issue_type__isnull=True) | Q(issue_type_id=issue.type_id))
            .prefetch_related("options")
        )

    def _payload(self, issue):
        properties = self._applicable(issue)
        return {
            "work_item_id": str(issue.id),
            "properties": CustomPropertySerializer(properties, many=True).data,
            "values": _read_values(issue, properties),
        }

    def get(self, request, slug, project_id, work_item_id):
        issue = self._issue(slug, project_id, work_item_id)
        if issue is None:
            return Response({"error": "Work item not found"}, status=status.HTTP_404_NOT_FOUND)
        return Response(self._payload(issue), status=status.HTTP_200_OK)

    def patch(self, request, slug, project_id, work_item_id):
        issue = self._issue(slug, project_id, work_item_id)
        if issue is None:
            return Response({"error": "Work item not found"}, status=status.HTTP_404_NOT_FOUND)
        incoming = request.data.get("values")
        if not isinstance(incoming, dict):
            return Response({"error": "values must be an object of {property_id: value}"}, status=400)

        properties = {str(p.id): p for p in self._applicable(issue)}
        writes, errors = [], {}
        for property_id, raw in incoming.items():
            prop = properties.get(str(property_id))
            if prop is None:
                errors[property_id] = "Unknown property for this work item"
                continue
            try:
                writes.append((prop, IssueCustomPropertyValueEndpoint._rows(prop, raw, project_id)))
            except ValueError as error:
                errors[property_id] = str(error)
        if errors:
            return Response(errors, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            for prop, rows in writes:
                CustomPropertyValue.objects.filter(issue=issue, custom_property=prop).delete()
                CustomPropertyValue.objects.bulk_create(
                    [
                        CustomPropertyValue(
                            issue=issue,
                            custom_property=prop,
                            project_id=issue.project_id,
                            workspace_id=issue.workspace_id,
                            created_by=request.user,
                            updated_by=request.user,
                            **row,
                        )
                        for row in rows
                    ]
                )
        return Response(self._payload(issue), status=status.HTTP_200_OK)
