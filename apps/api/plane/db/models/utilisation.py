# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Team utilisation (fork feature): workspace admins track each person's billability over the financial year.

Hours are typed in per person, per project, per month, as actuals or forecasts; they are not linked to
timesheets. Everything derived (available hours, billability %, hours still needed) is worked out by the
web app from these rows."""

# Django imports
from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models import Q

# Module imports
from .workspace import WorkspaceBaseModel

MAX_MONTH_HOURS = 744  # 31 days x 24 hours


class UtilisationSetting(WorkspaceBaseModel):
    """The workspace's working year: hours in a full year, the month the financial year starts, and the most
    hours a month counts as fully utilised (more is over-utilised)."""

    annual_hours = models.PositiveIntegerField(default=2080, validators=[MinValueValidator(1), MaxValueValidator(8784)])
    monthly_cap_hours = models.PositiveSmallIntegerField(
        default=168, validators=[MinValueValidator(1), MaxValueValidator(MAX_MONTH_HOURS)]
    )
    fy_start_month = models.PositiveSmallIntegerField(
        default=4, validators=[MinValueValidator(1), MaxValueValidator(12)]
    )

    class Meta:
        verbose_name = "Utilisation Setting"
        verbose_name_plural = "Utilisation Settings"
        db_table = "utilisation_settings"
        constraints = [
            models.UniqueConstraint(
                fields=["workspace"],
                condition=Q(deleted_at__isnull=True),
                name="utilisation_setting_unique_workspace",
            )
        ]


class UtilisationPerson(WorkspaceBaseModel):
    """A workspace member on the utilisation page, with when they started (and left) and their target."""

    member = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="utilisation_people")
    start_date = models.DateField()
    end_date = models.DateField(null=True, blank=True)
    target_pct = models.PositiveSmallIntegerField(default=70, validators=[MaxValueValidator(100)])

    class Meta:
        verbose_name = "Utilisation Person"
        verbose_name_plural = "Utilisation People"
        db_table = "utilisation_people"
        constraints = [
            models.UniqueConstraint(
                fields=["workspace", "member"],
                condition=Q(deleted_at__isnull=True),
                name="utilisation_person_unique_member",
            )
        ]


class UtilisationProject(WorkspaceBaseModel):
    """What hours go to. Delivery is billable by default; presales and internal are not."""

    class Kind(models.TextChoices):
        DELIVERY = "delivery", "Delivery"
        PRESALES = "presales", "Presales"
        INTERNAL = "internal", "Internal"

    name = models.CharField(max_length=255)
    kind = models.CharField(max_length=16, choices=Kind.choices, default=Kind.DELIVERY)
    billable = models.BooleanField(default=True)

    class Meta:
        verbose_name = "Utilisation Project"
        verbose_name_plural = "Utilisation Projects"
        db_table = "utilisation_projects"
        ordering = ("name",)
        constraints = [
            models.UniqueConstraint(
                fields=["workspace", "name"],
                condition=Q(deleted_at__isnull=True),
                name="utilisation_project_unique_name",
            )
        ]


class UtilisationEntry(WorkspaceBaseModel):
    """Hours one person spends on one project in one month (`month` is the 1st), actual or forecast."""

    person = models.ForeignKey(UtilisationPerson, on_delete=models.CASCADE, related_name="entries")
    project = models.ForeignKey(UtilisationProject, on_delete=models.CASCADE, related_name="entries")
    month = models.DateField()
    hours = models.DecimalField(
        max_digits=6, decimal_places=2, validators=[MinValueValidator(0), MaxValueValidator(MAX_MONTH_HOURS)]
    )
    is_forecast = models.BooleanField(default=False)

    class Meta:
        verbose_name = "Utilisation Entry"
        verbose_name_plural = "Utilisation Entries"
        db_table = "utilisation_entries"
        constraints = [
            models.UniqueConstraint(
                fields=["person", "project", "month"],
                condition=Q(deleted_at__isnull=True),
                name="utilisation_entry_unique_month",
            )
        ]
