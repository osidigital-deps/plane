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
