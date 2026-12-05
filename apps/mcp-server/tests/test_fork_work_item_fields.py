"""OSI fork: the work item fields and custom properties reach the fork's public API as intended.

Every HTTP call is intercepted at requests.Session, so these run offline and check the exact method, URL and body.
"""

from __future__ import annotations

import asyncio
import json
import os

import pytest
import requests
from fastmcp import FastMCP

os.environ.setdefault("PLANE_API_KEY", "test")
os.environ.setdefault("PLANE_WORKSPACE_SLUG", "test")

WS = os.environ["PLANE_WORKSPACE_SLUG"]
PROJECT = "11111111-1111-1111-1111-111111111111"
ITEM = "22222222-2222-2222-2222-222222222222"
USER = "33333333-3333-3333-3333-333333333333"


class FakeResponse:
    def __init__(self, body):
        self.status_code = 200
        self.reason = "OK"
        self._body = body
        self.content = json.dumps(body).encode()
        self.headers = {"content-type": "application/json"}
        self.text = self.content.decode()

    def json(self):
        return self._body


@pytest.fixture
def calls(monkeypatch):
    """Record (method, url, json body) of every request; answer with a minimal work item."""
    seen: list[tuple[str, str, dict | None]] = []

    def fake(method):
        def send(self, url, headers=None, json=None, params=None, timeout=None, **_):  # noqa: A002
            seen.append((method, url, json))
            body = {"id": ITEM, "name": "x", "project": PROJECT, "workspace": "w", "values": {}, "properties": []}
            return FakeResponse(body)

        return send

    for method in ("get", "post", "patch", "put", "delete"):
        monkeypatch.setattr(requests.Session, method, fake(method.upper()))
    return seen


@pytest.fixture(scope="module")
def mcp():
    from plane_mcp.tools import register_tools

    server = FastMCP("fork-fields")
    register_tools(server)
    return server


def call(mcp, name, args):
    return asyncio.new_event_loop().run_until_complete(mcp.call_tool(name, args))


def test_update_sends_lead_reviewer_hold_and_actual_end_date(mcp, calls):
    call(
        mcp,
        "workitem",
        {
            "action": "update",
            "project_id": PROJECT,
            "workitem_id": ITEM,
            "lead": USER,
            "reviewer": USER,
            "held_for": "44444444-4444-4444-4444-444444444444",
            "actual_end_date": "2026-12-05",
        },
    )
    method, url, body = calls[-1]
    assert method == "PATCH"
    assert url.endswith(f"/workspaces/{WS}/projects/{PROJECT}/work-items/{ITEM}/")
    assert body == {
        "lead": USER,
        "reviewer": USER,
        "held_for": "44444444-4444-4444-4444-444444444444",
        "actual_end_date": "2026-12-05",
    }


def test_null_clears_and_omitted_fields_are_left_alone(mcp, calls):
    call(mcp, "workitem", {"action": "update", "project_id": PROJECT, "workitem_id": ITEM, "lead": None, "name": "y"})
    _, _, body = calls[-1]
    assert body == {"name": "y", "lead": None}


def test_create_carries_the_fork_fields(mcp, calls):
    call(mcp, "workitem", {"action": "create", "project_id": PROJECT, "name": "New", "reviewer": USER})
    method, url, body = calls[-1]
    assert method == "POST" and url.endswith(f"/projects/{PROJECT}/work-items/")
    assert body["name"] == "New" and body["reviewer"] == USER
    assert "lead" not in body


def test_custom_property_list_and_values(mcp, calls):
    call(mcp, "custom_property", {"action": "list", "project_id": PROJECT, "type_id": "t1"})
    method, url, _ = calls[-1]
    assert method == "GET" and url.endswith(f"/workspaces/{WS}/projects/{PROJECT}/custom-properties/")

    call(mcp, "custom_property", {"action": "get_values", "project_id": PROJECT, "workitem_id": ITEM})
    assert calls[-1][1].endswith(f"/projects/{PROJECT}/work-items/{ITEM}/custom-property-values/")

    values = {"p1": "staging", "p2": ["o1", "o2"], "p3": None}
    call(mcp, "custom_property", {"action": "set_values", "project_id": PROJECT, "workitem_id": ITEM, "values": values})
    method, url, body = calls[-1]
    assert method == "PATCH" and url.endswith(f"/work-items/{ITEM}/custom-property-values/")
    assert body == {"values": values}


def test_custom_property_set_values_requires_values(mcp, calls):
    result = call(mcp, "custom_property", {"action": "set_values", "project_id": PROJECT, "workitem_id": ITEM})
    assert "values" in str(result) and not calls


def test_hold_resume_and_move(mcp, calls):
    call(mcp, "workitem", {"action": "hold", "project_id": PROJECT, "workitem_id": ITEM, "held_for": "w9"})
    method, url, body = calls[-1]
    assert method == "POST" and url.endswith(f"/work-items/{ITEM}/hold/") and body == {"held_for_id": "w9"}

    call(mcp, "workitem", {"action": "resume", "project_id": PROJECT, "workitem_id": ITEM})
    assert calls[-1][0] == "DELETE" and calls[-1][1].endswith(f"/work-items/{ITEM}/hold/")

    call(mcp, "workitem", {"action": "move_targets", "project_id": PROJECT, "workitem_id": ITEM})
    assert calls[-1][0] == "GET" and calls[-1][1].endswith(f"/work-items/{ITEM}/move/")

    call(mcp, "workitem", {"action": "move", "project_id": PROJECT, "workitem_id": ITEM, "target_project_id": "p2"})
    method, url, body = calls[-1]
    assert method == "POST" and url.endswith(f"/work-items/{ITEM}/move/") and body == {"target_project_id": "p2"}


def test_move_needs_a_target(mcp, calls):
    result = call(mcp, "workitem", {"action": "move", "project_id": PROJECT, "workitem_id": ITEM})
    assert "target_project_id" in str(result) and not calls


def test_custom_property_admin(mcp, calls):
    options = [{"name": "UI"}, {"name": "API", "color": "#09f"}]
    call(
        mcp,
        "custom_property",
        {"action": "create", "project_id": PROJECT, "name": "Area", "property_type": "select", "options": options},
    )
    method, url, body = calls[-1]
    assert method == "POST" and url.endswith(f"/projects/{PROJECT}/custom-properties/")
    assert body == {"name": "Area", "property_type": "select", "options": options}

    call(
        mcp,
        "custom_property",
        {"action": "update", "project_id": PROJECT, "property_id": "p1", "is_required": False},
    )
    method, url, body = calls[-1]
    assert method == "PATCH" and url.endswith("/custom-properties/p1/") and body == {"is_required": False}

    call(mcp, "custom_property", {"action": "delete", "project_id": PROJECT, "property_id": "p1"})
    assert calls[-1][0] == "DELETE" and calls[-1][1].endswith("/custom-properties/p1/")


def test_custom_property_create_checks_the_type(mcp, calls):
    result = call(
        mcp, "custom_property", {"action": "create", "project_id": PROJECT, "name": "X", "property_type": "date"}
    )
    assert "property_type" in str(result) and not calls
