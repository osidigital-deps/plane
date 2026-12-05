"""OSI fork: project custom properties and their values on work items.

Custom properties are user-defined fields on the work items of one project (text, number, person, select,
multi_select), optionally limited to one work item type. They are defined in the Plane web app; this tool reads
the definitions and reads or sets the values on a work item.
"""

from __future__ import annotations

from typing import Any, Literal

from fastmcp import FastMCP

from plane_mcp.client import get_plane_client_context
from plane_mcp.fork_api import ForkApi
from plane_mcp.toolkit import Action, build_annotations, build_description, missing

NAME = "custom_property"
TITLE = "Custom properties"

ACTIONS = (
    Action(
        "list",
        ("project_id",),
        ("type_id", "include_inactive"),
        note="definitions with their options; type_id narrows to the properties that apply to that work item type",
        read=True,
    ),
    Action(
        "get_values",
        ("project_id", "workitem_id"),
        note="the properties that apply to the work item and its current values",
        read=True,
    ),
    Action(
        "set_values",
        ("project_id", "workitem_id", "values"),
        note="only the properties you name change; all are checked before any is saved",
    ),
)

FOOTER = (
    "values is an object of {property_id: value}. Value shape by property_type: text -> string, "
    "number -> number, select -> one option id, multi_select -> list of option ids, person -> one user id "
    "(or a list when the property's is_multi is true). Use null or [] to clear a value.\n"
    "Option ids and property ids come from list (or get_values). Person values must be project members."
)

LEGACY: dict[str, str] = {}


def register(mcp: FastMCP) -> None:
    @mcp.tool(
        name=NAME,
        description=build_description("Custom properties on work items (OSI Plane).", ACTIONS, FOOTER),
        annotations=build_annotations(TITLE, ACTIONS),
    )
    def custom_property(
        action: Literal["list", "get_values", "set_values"],
        project_id: str = "",
        workitem_id: str = "",
        type_id: str = "",
        include_inactive: bool = False,
        values: dict[str, Any] | None = None,
    ) -> dict[str, Any] | list[Any] | str:
        client, workspace_slug = get_plane_client_context()
        api = ForkApi(client)

        if not project_id:
            return missing(action, "project_id")

        if action == "list":
            return api.custom_properties(workspace_slug, project_id, type_id=type_id, include_inactive=include_inactive)

        if not workitem_id:
            return missing(action, "workitem_id")

        if action == "get_values":
            return api.custom_property_values(workspace_slug, project_id, workitem_id)

        if values is None or not isinstance(values, dict) or not values:
            return missing(action, "values")
        return api.set_custom_property_values(workspace_slug, project_id, workitem_id, values)
