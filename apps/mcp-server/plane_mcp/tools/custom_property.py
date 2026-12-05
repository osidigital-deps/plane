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
from plane_mcp.toolkit import Action, build_annotations, build_description, missing, needs, one_of

PROPERTY_TYPES = ("text", "number", "person", "select", "multi_select")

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
    Action(
        "create",
        ("project_id", "name", "property_type"),
        ("description", "type_id", "is_multi", "is_required", "options"),
        note="project admins",
    ),
    Action(
        "update",
        ("project_id", "property_id"),
        ("name", "description", "is_multi", "is_required", "is_active", "options"),
        note="project admins; property_type cannot change",
    ),
    Action("delete", ("project_id", "property_id"), note="project admins; removes its values too", destructive=True),
)

FOOTER = (
    "values is an object of {property_id: value}. Value shape by property_type: text -> string, "
    "number -> number, select -> one option id, multi_select -> list of option ids, person -> one user id "
    "(or a list when the property's is_multi is true). Use null or [] to clear a value.\n"
    "Option ids and property ids come from list (or get_values). Person values must be project members.\n"
    f"property_type: {', '.join(PROPERTY_TYPES)}. select and multi_select need options: a list of {{name, color?}}; "
    "on update, pass the whole list -- keep an option by including its id, leave one out to remove it. "
    "type_id limits the property to one work item type. is_multi lets a person property hold several people."
)

LEGACY: dict[str, str] = {}


def register(mcp: FastMCP) -> None:
    @mcp.tool(
        name=NAME,
        description=build_description("Custom properties on work items (OSI Plane).", ACTIONS, FOOTER),
        annotations=build_annotations(TITLE, ACTIONS),
    )
    def custom_property(
        action: Literal["list", "get_values", "set_values", "create", "update", "delete"],
        project_id: str = "",
        workitem_id: str = "",
        property_id: str = "",
        type_id: str = "",
        include_inactive: bool = False,
        values: dict[str, Any] | None = None,
        name: str = "",
        description: str | None = None,
        property_type: str = "",
        # False is a real value for these, so None means "not given".
        is_multi: bool | None = None,
        is_required: bool | None = None,
        is_active: bool | None = None,
        options: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any] | list[Any] | str:
        client, workspace_slug = get_plane_client_context()
        api = ForkApi(client)

        if not project_id:
            return missing(action, "project_id")

        if action == "list":
            return api.custom_properties(workspace_slug, project_id, type_id=type_id, include_inactive=include_inactive)

        if action in ("create", "update", "delete"):
            return _admin(
                api,
                workspace_slug,
                project_id,
                action,
                property_id,
                name,
                description,
                property_type,
                type_id,
                is_multi,
                is_required,
                is_active,
                options,
            )

        if not workitem_id:
            return missing(action, "workitem_id")

        if action == "get_values":
            return api.custom_property_values(workspace_slug, project_id, workitem_id)

        if values is None or not isinstance(values, dict) or not values:
            return missing(action, "values")
        return api.set_custom_property_values(workspace_slug, project_id, workitem_id, values)


def _admin(  # noqa: PLR0913 - mirrors the tool's arguments
    api: ForkApi,
    workspace_slug: str,
    project_id: str,
    action: str,
    property_id: str,
    name: str,
    description: str | None,
    property_type: str,
    type_id: str,
    is_multi: bool | None,
    is_required: bool | None,
    is_active: bool | None,
    options: list[dict[str, Any]] | None,
) -> Any:
    if action == "create":
        if error := needs(action, name=name, property_type=property_type):
            return error
        if error := one_of("property_type", property_type, PROPERTY_TYPES):
            return error
        body: dict[str, Any] = {"name": name, "property_type": property_type}
        if type_id:
            body["issue_type"] = type_id
    else:
        if not property_id:
            return missing(action, "property_id")
        if action == "delete":
            api.delete_custom_property(workspace_slug, project_id, property_id)
            return {"property_id": property_id, "deleted": True}
        body = {"name": name} if name else {}
    optional = {
        "description": description,
        "is_multi": is_multi,
        "is_required": is_required,
        "is_active": is_active,
        "options": options,
    }
    body |= {key: value for key, value in optional.items() if value is not None}
    if action == "create":
        return api.create_custom_property(workspace_slug, project_id, body)
    if not body:
        return missing(action, "a field to change")
    return api.update_custom_property(workspace_slug, project_id, property_id, body)
