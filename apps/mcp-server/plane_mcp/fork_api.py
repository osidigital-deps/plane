"""OSI fork: calls to the fork's own public API endpoints, which plane-sdk does not know about.

Built on plane-sdk's BaseResource with the same Configuration as the client in use, so these calls share its
base URL, API key, retries, timeouts and HttpError handling.
"""

from __future__ import annotations

from typing import Any

from plane.api.base_resource import BaseResource
from plane.models.work_items import CreateWorkItem, UpdateWorkItem

# Work item fields the fork adds. The upstream request models ignore unknown fields, so these subclasses declare
# them; the API validates them (lead and reviewer must be project members, held_for a work item in the workspace).
FORK_WORK_ITEM_FIELDS = ("lead", "reviewer", "held_for", "actual_end_date")


class ForkCreateWorkItem(CreateWorkItem):
    lead: str | None = None
    reviewer: str | None = None
    held_for: str | None = None
    actual_end_date: str | None = None


class ForkUpdateWorkItem(UpdateWorkItem):
    lead: str | None = None
    reviewer: str | None = None
    held_for: str | None = None
    actual_end_date: str | None = None


class ForkApi(BaseResource):
    """The fork's /api/v1 endpoints, relative to /workspaces/."""

    def __init__(self, client: Any) -> None:
        super().__init__(client.config, "/workspaces/")

    # ---- custom properties ------------------------------------------------------------------------------------
    def custom_properties(
        self, workspace_slug: str, project_id: str, type_id: str = "", include_inactive: bool = False
    ) -> list[dict[str, Any]]:
        params: dict[str, Any] = {}
        if type_id:
            params["type_id"] = type_id
        if include_inactive:
            params["include_inactive"] = "true"
        return self._get(f"{workspace_slug}/projects/{project_id}/custom-properties", params=params or None)

    def custom_property_values(self, workspace_slug: str, project_id: str, work_item_id: str) -> dict[str, Any]:
        return self._get(f"{workspace_slug}/projects/{project_id}/work-items/{work_item_id}/custom-property-values")

    def set_custom_property_values(
        self, workspace_slug: str, project_id: str, work_item_id: str, values: dict[str, Any]
    ) -> dict[str, Any]:
        return self._patch(
            f"{workspace_slug}/projects/{project_id}/work-items/{work_item_id}/custom-property-values",
            {"values": values},
        )

    # ---- timesheets ---------------------------------------------------------------------------------------------
    def timesheet_week(self, workspace_slug: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return self._get(f"{workspace_slug}/timesheets/week", params=params or None)

    def set_timesheet_week(self, workspace_slug: str, data: dict[str, Any]) -> dict[str, Any]:
        return self._put(f"{workspace_slug}/timesheets/week", data)

    def submit_timesheet_week(self, workspace_slug: str, data: dict[str, Any]) -> dict[str, Any]:
        return self._post(f"{workspace_slug}/timesheets/week/submit", data)

    def timesheet_review(self, workspace_slug: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return self._get(f"{workspace_slug}/timesheets/review", params=params or None)

    def review_timesheet(self, workspace_slug: str, data: dict[str, Any]) -> dict[str, Any]:
        return self._post(f"{workspace_slug}/timesheets/review", data)

    def timesheet_report(self, workspace_slug: str, params: dict[str, Any]) -> dict[str, Any]:
        return self._get(f"{workspace_slug}/timesheets/report", params=params)

    def timesheet_summary(self, workspace_slug: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return self._get(f"{workspace_slug}/timesheets/summary", params=params or None)

    def write_timesheet_summary(self, workspace_slug: str, data: dict[str, Any]) -> dict[str, Any]:
        return self._post(f"{workspace_slug}/timesheets/summary", data)

    def work_item_time(self, workspace_slug: str, project_id: str, work_item_id: str) -> Any:
        return self._get(f"{workspace_slug}/projects/{project_id}/work-items/{work_item_id}/work-logs")

    def log_work_item_time(
        self, workspace_slug: str, project_id: str, work_item_id: str, data: dict[str, Any]
    ) -> dict[str, Any]:
        return self._post(f"{workspace_slug}/projects/{project_id}/work-items/{work_item_id}/work-logs", data)

    def timesheet_activities(self, workspace_slug: str, project_id: str) -> list[dict[str, Any]]:
        return self._get(f"{workspace_slug}/projects/{project_id}/timesheets/activities")

    def add_timesheet_activity(self, workspace_slug: str, project_id: str, data: dict[str, Any]) -> Any:
        return self._post(f"{workspace_slug}/projects/{project_id}/timesheets/activities", data)

    def update_timesheet_activity(
        self, workspace_slug: str, project_id: str, activity_id: str, data: dict[str, Any]
    ) -> Any:
        return self._patch(f"{workspace_slug}/projects/{project_id}/timesheets/activities/{activity_id}", data)

    def remove_timesheet_activity(self, workspace_slug: str, project_id: str, activity_id: str) -> Any:
        return self._delete(f"{workspace_slug}/projects/{project_id}/timesheets/activities/{activity_id}")

    def osi_mapping(self, workspace_slug: str, project_id: str) -> dict[str, Any]:
        return self._get(f"{workspace_slug}/projects/{project_id}/timesheets/osi")

    def set_osi_mapping(self, workspace_slug: str, project_id: str, data: dict[str, Any]) -> dict[str, Any]:
        return self._put(f"{workspace_slug}/projects/{project_id}/timesheets/osi", data)

    # ---- workload and metrics (read-only) ----------------------------------------------------------------------
    def workload(self, workspace_slug: str, project_ids: list[str] | None = None) -> dict[str, Any]:
        params = {"projects": ",".join(project_ids)} if project_ids else None
        return self._get(f"{workspace_slug}/workload", params=params)

    def team_metrics(self, workspace_slug: str, project_id: str, days: int = 0, lead_id: str = "") -> dict[str, Any]:
        params: dict[str, Any] = {}
        if days:
            params["days"] = days
        if lead_id:
            params["lead_id"] = lead_id
        return self._get(f"{workspace_slug}/projects/{project_id}/team-metrics", params=params or None)

    def dora_metrics(self, workspace_slug: str, project_id: str, days: int = 0) -> dict[str, Any]:
        params = {"days": days} if days else None
        return self._get(f"{workspace_slug}/projects/{project_id}/dora-metrics", params=params)

    # ---- work item actions and project admin ------------------------------------------------------------------
    def hold_work_item(self, workspace_slug: str, project_id: str, work_item_id: str, held_for: str = "") -> Any:
        body = {"held_for_id": held_for} if held_for else {}
        return self._post(f"{workspace_slug}/projects/{project_id}/work-items/{work_item_id}/hold", body)

    def resume_work_item(self, workspace_slug: str, project_id: str, work_item_id: str) -> Any:
        url = self._build_url(f"{workspace_slug}/projects/{project_id}/work-items/{work_item_id}/hold")
        response = self.session.delete(url, headers=self._headers(), timeout=self.config.timeout)
        return self._handle_response(response)

    def move_targets(self, workspace_slug: str, project_id: str, work_item_id: str, target_project_id: str = "") -> Any:
        params = {"target_project_id": target_project_id} if target_project_id else None
        return self._get(f"{workspace_slug}/projects/{project_id}/work-items/{work_item_id}/move", params=params)

    def move_work_item(self, workspace_slug: str, project_id: str, work_item_id: str, target_project_id: str) -> Any:
        return self._post(
            f"{workspace_slug}/projects/{project_id}/work-items/{work_item_id}/move",
            {"target_project_id": target_project_id},
        )

    def create_custom_property(self, workspace_slug: str, project_id: str, data: dict[str, Any]) -> Any:
        return self._post(f"{workspace_slug}/projects/{project_id}/custom-properties", data)

    def update_custom_property(
        self, workspace_slug: str, project_id: str, property_id: str, data: dict[str, Any]
    ) -> Any:
        return self._patch(f"{workspace_slug}/projects/{project_id}/custom-properties/{property_id}", data)

    def delete_custom_property(self, workspace_slug: str, project_id: str, property_id: str) -> None:
        self._delete(f"{workspace_slug}/projects/{project_id}/custom-properties/{property_id}")
