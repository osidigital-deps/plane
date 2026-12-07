# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Team utilisation (fork feature): workspace admins only. See plane/db/models/utilisation.py.

GET  utilisation/?fy=2026          the settings, people, projects and that financial year's entries
PATCH utilisation/settings/        {annual_hours?, fy_start_month?}
POST utilisation/people/           {member_id, start_date, end_date?, target_pct?}; PATCH|DELETE people/<id>/
POST utilisation/projects/         {name, kind, billable?}; PATCH|DELETE projects/<id>/
PUT  utilisation/entries/          {person_id, project_id, month, hours, is_forecast}; 0 hours deletes"""

from datetime import date
from decimal import Decimal, InvalidOperation

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Count, Q
from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response

from . import BaseAPIView
from plane.app.permissions import ROLE, allow_permission
from plane.db.models import (
    UtilisationEntry,
    UtilisationPerson,
    UtilisationProject,
    UtilisationSetting,
    Workspace,
    WorkspaceMember,
)
from plane.db.models.utilisation import MAX_MONTH_HOURS


class _Invalid(Exception):
    pass


def _workspace(slug):
    return Workspace.objects.get(slug=slug)


def _settings(workspace):
    setting, _ = UtilisationSetting.objects.get_or_create(workspace=workspace)
    return setting


def _date(value, field, required=True):
    if value in (None, ""):
        if required:
            raise _Invalid(f"{field} is required")
        return None
    try:
        return date.fromisoformat(str(value))
    except ValueError:
        raise _Invalid(f"{field} must be a date (YYYY-MM-DD)")


def _int(value, field, low, high):
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise _Invalid(f"{field} must be a whole number")
    if not low <= number <= high:
        raise _Invalid(f"{field} must be between {low} and {high}")
    return number


def _add_months(day, months):
    total = day.year * 12 + day.month - 1 + months
    return date(total // 12, total % 12 + 1, 1)


def _fy_of(day, start_month):
    return day.year if day.month >= start_month else day.year - 1


def _settings_json(setting):
    return {
        "annual_hours": setting.annual_hours,
        "fy_start_month": setting.fy_start_month,
        "monthly_cap_hours": setting.monthly_cap_hours,
    }


def _person_json(person):
    return {
        "id": str(person.id),
        "member_id": str(person.member_id),
        "start_date": person.start_date.isoformat(),
        "end_date": person.end_date.isoformat() if person.end_date else None,
        "target_pct": person.target_pct,
    }


def _project_json(project, entry_count=0):
    return {
        "id": str(project.id),
        "name": project.name,
        "kind": project.kind,
        "billable": project.billable,
        "entry_count": entry_count,
    }


def _bad(error):
    return Response({"error": str(error)}, status=status.HTTP_400_BAD_REQUEST)


class UtilisationEndpoint(BaseAPIView):
    @allow_permission([ROLE.ADMIN], level="WORKSPACE")
    def get(self, request, slug):
        workspace = _workspace(slug)
        setting = _settings(workspace)
        try:
            fy = _int(request.query_params.get("fy"), "fy", 2000, 2100) if request.query_params.get("fy") else None
        except _Invalid as error:
            return _bad(error)
        if fy is None:
            fy = _fy_of(timezone.localdate(), setting.fy_start_month)
        start = date(fy, setting.fy_start_month, 1)
        end = _add_months(start, 12)

        people = UtilisationPerson.objects.filter(workspace=workspace).order_by("created_at")
        projects = UtilisationProject.objects.filter(workspace=workspace).annotate(n=Count("entries")).order_by("name")
        entries = UtilisationEntry.objects.filter(workspace=workspace, month__gte=start, month__lt=end).order_by(
            "month"
        )
        return Response(
            {
                "fy": fy,
                "settings": _settings_json(setting),
                "people": [_person_json(p) for p in people],
                "projects": [_project_json(p, p.n) for p in projects],
                "entries": [
                    {
                        "person_id": str(e.person_id),
                        "project_id": str(e.project_id),
                        "month": e.month.isoformat(),
                        "hours": f"{e.hours:.2f}",
                        "is_forecast": e.is_forecast,
                    }
                    for e in entries
                ],
            }
        )


class UtilisationSettingsEndpoint(BaseAPIView):
    @allow_permission([ROLE.ADMIN], level="WORKSPACE")
    def patch(self, request, slug):
        setting = _settings(_workspace(slug))
        try:
            if "annual_hours" in request.data:
                setting.annual_hours = _int(request.data["annual_hours"], "annual_hours", 1, 8784)
            if "monthly_cap_hours" in request.data:
                setting.monthly_cap_hours = _int(
                    request.data["monthly_cap_hours"], "monthly_cap_hours", 1, MAX_MONTH_HOURS
                )
            if "fy_start_month" in request.data:
                setting.fy_start_month = _int(request.data["fy_start_month"], "fy_start_month", 1, 12)
        except _Invalid as error:
            return _bad(error)
        setting.save()
        return Response(_settings_json(setting))


class UtilisationPersonEndpoint(BaseAPIView):
    def _apply(self, person, data):
        if "start_date" in data:
            person.start_date = _date(data["start_date"], "start_date")
        if "end_date" in data:
            person.end_date = _date(data["end_date"], "end_date", required=False)
        if "target_pct" in data:
            person.target_pct = _int(data["target_pct"], "target_pct", 0, 100)
        if person.end_date and person.end_date < person.start_date:
            raise _Invalid("end_date is before start_date")

    @allow_permission([ROLE.ADMIN], level="WORKSPACE")
    def post(self, request, slug):
        workspace = _workspace(slug)
        member_id = request.data.get("member_id")
        if not WorkspaceMember.objects.filter(workspace=workspace, member_id=member_id, is_active=True).exists():
            return _bad("member_id is not a member of this workspace")
        if UtilisationPerson.objects.filter(workspace=workspace, member_id=member_id).exists():
            return _bad("this person is already on the page")
        person = UtilisationPerson(workspace=workspace, member_id=member_id)
        try:
            self._apply(person, {"start_date": request.data.get("start_date"), **request.data})
        except _Invalid as error:
            return _bad(error)
        person.save()
        return Response(_person_json(person), status=status.HTTP_201_CREATED)

    @allow_permission([ROLE.ADMIN], level="WORKSPACE")
    def patch(self, request, slug, pk):
        person = UtilisationPerson.objects.get(workspace__slug=slug, pk=pk)
        try:
            self._apply(person, request.data)
        except _Invalid as error:
            return _bad(error)
        # hours in months the new dates no longer cover would still count: delete them, but only when asked
        outside = UtilisationEntry.objects.filter(person=person).filter(
            Q(month__lt=date(person.start_date.year, person.start_date.month, 1))
            | (Q(month__gt=person.end_date) if person.end_date else Q(pk__in=[]))
        )
        count = outside.count()
        if count and request.data.get("drop_outside") is not True:
            return Response(
                {
                    "error": f"{count} month(s) of hours fall outside the new dates",
                    "outside_entries": count,
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        with transaction.atomic():
            outside.delete(soft=False)
            person.save()
        return Response(_person_json(person))

    @allow_permission([ROLE.ADMIN], level="WORKSPACE")
    def delete(self, request, slug, pk):
        # hard delete: nothing here has an undo, and soft delete cascades only through a background job
        UtilisationEntry.objects.filter(person_id=pk, workspace__slug=slug).delete(soft=False)
        UtilisationPerson.objects.get(workspace__slug=slug, pk=pk).delete(soft=False)
        return Response(status=status.HTTP_204_NO_CONTENT)


class UtilisationProjectEndpoint(BaseAPIView):
    def _apply(self, project, data, creating=False):
        if "name" in data or creating:
            name = str(data.get("name") or "").strip()
            if not name:
                raise _Invalid("name is required")
            clash = UtilisationProject.objects.filter(workspace_id=project.workspace_id, name__iexact=name)
            if clash.exclude(pk=project.pk).exists():
                raise _Invalid("a project with this name already exists")
            project.name = name
        if "kind" in data or creating:
            kind = data.get("kind") or UtilisationProject.Kind.DELIVERY
            if kind not in UtilisationProject.Kind.values:
                raise _Invalid("kind must be delivery, presales or internal")
            project.kind = kind
            if creating and "billable" not in data:
                project.billable = kind == UtilisationProject.Kind.DELIVERY
        if "billable" in data:
            project.billable = bool(data["billable"])

    @allow_permission([ROLE.ADMIN], level="WORKSPACE")
    def post(self, request, slug):
        project = UtilisationProject(workspace=_workspace(slug))
        try:
            self._apply(project, request.data, creating=True)
        except _Invalid as error:
            return _bad(error)
        project.save()
        return Response(_project_json(project), status=status.HTTP_201_CREATED)

    @allow_permission([ROLE.ADMIN], level="WORKSPACE")
    def patch(self, request, slug, pk):
        project = UtilisationProject.objects.get(workspace__slug=slug, pk=pk)
        try:
            self._apply(project, request.data)
        except _Invalid as error:
            return _bad(error)
        project.save()
        return Response(_project_json(project, project.entries.count()))

    @allow_permission([ROLE.ADMIN], level="WORKSPACE")
    def delete(self, request, slug, pk):
        UtilisationEntry.objects.filter(project_id=pk, workspace__slug=slug).delete(soft=False)
        UtilisationProject.objects.get(workspace__slug=slug, pk=pk).delete(soft=False)
        return Response(status=status.HTTP_204_NO_CONTENT)


class UtilisationEntryEndpoint(BaseAPIView):
    @allow_permission([ROLE.ADMIN], level="WORKSPACE")
    def put(self, request, slug):
        data = request.data
        try:
            person = UtilisationPerson.objects.get(workspace__slug=slug, pk=data.get("person_id"))
            project = UtilisationProject.objects.get(workspace__slug=slug, pk=data.get("project_id"))
        except (UtilisationPerson.DoesNotExist, UtilisationProject.DoesNotExist, ValidationError):
            return _bad("unknown person or project")
        try:
            month = _date(data.get("month"), "month")
            if month.day != 1:
                raise _Invalid("month must be the 1st of the month")
            try:
                hours = Decimal(str(data.get("hours"))).quantize(Decimal("0.01"))
            except InvalidOperation:
                raise _Invalid("hours must be a number")
            if not hours.is_finite() or not 0 <= hours <= MAX_MONTH_HOURS:
                raise _Invalid(f"hours must be between 0 and {MAX_MONTH_HOURS}")
            # employed for at least part of the month (clearing hours is always allowed)
            employed = _add_months(month, 1) > person.start_date and not (person.end_date and month > person.end_date)
            if hours and not employed:
                raise _Invalid("the person was not employed in that month")
        except _Invalid as error:
            return _bad(error)

        existing = UtilisationEntry.objects.filter(person=person, project=project, month=month)
        if hours == 0:
            existing.delete(soft=False)
            return Response({"deleted": True})
        entry, _ = UtilisationEntry.objects.update_or_create(
            person=person,
            project=project,
            month=month,
            defaults={"hours": hours, "is_forecast": bool(data.get("is_forecast")), "workspace": person.workspace},
        )
        return Response(
            {
                "person_id": str(entry.person_id),
                "project_id": str(entry.project_id),
                "month": entry.month.isoformat(),
                "hours": f"{entry.hours:.2f}",
                "is_forecast": entry.is_forecast,
            }
        )
