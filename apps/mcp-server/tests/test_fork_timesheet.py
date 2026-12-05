"""OSI fork: the timesheet tool sends the fork's timesheet API the requests the web app sends.

Every HTTP call is intercepted at requests.Session, so these run offline and check method, URL and body/params.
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
    seen: list[tuple[str, str, dict | None, dict | None]] = []

    def fake(method):
        def send(self, url, headers=None, json=None, params=None, timeout=None, **_):  # noqa: A002
            seen.append((method, url, json, params))
            return FakeResponse({"osi_project": "OLD", "osi_task": "Keep", "status": "ok"})

        return send

    for method in ("get", "post", "patch", "put", "delete"):
        monkeypatch.setattr(requests.Session, method, fake(method.upper()))
    return seen


@pytest.fixture(scope="module")
def mcp():
    from plane_mcp.tools import register_tools

    server = FastMCP("fork-timesheet")
    register_tools(server)
    return server


def call(mcp, args):
    return asyncio.new_event_loop().run_until_complete(mcp.call_tool("timesheet", args))


def test_log_time_on_a_work_item(mcp, calls):
    call(
        mcp,
        {
            "action": "log_time",
            "project_id": PROJECT,
            "workitem_id": ITEM,
            "day": "2026-12-01",
            "minutes": 90,
            "activity_id": "a1",
            "note": "outline",
        },
    )
    method, url, body, _ = calls[-1]
    assert method == "POST" and url.endswith(f"/workspaces/{WS}/projects/{PROJECT}/work-items/{ITEM}/work-logs/")
    assert body == {"day": "2026-12-01", "minutes": 90, "activity_id": "a1", "note": "outline"}


def test_week_read_set_submit_and_withdraw(mcp, calls):
    call(mcp, {"action": "get_week", "week": "2026-12-02", "member_id": USER})
    method, url, _, params = calls[-1]
    assert method == "GET" and url.endswith(f"/workspaces/{WS}/timesheets/week/")
    assert params == {"week": "2026-12-02", "member": USER}

    entries = [{"issue_id": ITEM, "day": "2026-12-02", "minutes": 60}]
    call(mcp, {"action": "set_week", "week": "2026-11-30", "entries": entries})
    method, url, body, _ = calls[-1]
    assert method == "PUT" and body == {"week": "2026-11-30", "entries": entries}

    call(mcp, {"action": "submit_week", "week": "2026-11-30"})
    assert calls[-1][0] == "POST" and calls[-1][1].endswith("/timesheets/week/submit/")
    assert calls[-1][2] == {"week": "2026-11-30", "action": "submit"}
    call(mcp, {"action": "withdraw_week"})
    assert calls[-1][2] == {"action": "withdraw"}


def test_review_approve_reject_and_report(mcp, calls):
    call(mcp, {"action": "approve", "week": "2026-11-30", "member_id": USER, "workitem_ids": [ITEM]})
    method, url, body, _ = calls[-1]
    assert method == "POST" and url.endswith("/timesheets/review/")
    assert body == {"week": "2026-11-30", "member_id": USER, "action": "approve", "issue_ids": [ITEM]}

    call(mcp, {"action": "reject", "week": "2026-11-30", "member_id": USER, "note": "split it"})
    assert calls[-1][2] == {"week": "2026-11-30", "member_id": USER, "action": "reject", "note": "split it"}

    call(mcp, {"action": "report", "from_date": "2026-11-01", "to_date": "2026-11-30", "project_id": PROJECT})
    method, url, _, params = calls[-1]
    assert url.endswith("/timesheets/report/") and params == {
        "from": "2026-11-01",
        "to": "2026-11-30",
        "project": PROJECT,
    }


def test_required_arguments_are_named(mcp, calls):
    assert "minutes" in str(call(mcp, {"action": "log_time", "project_id": PROJECT, "workitem_id": ITEM, "day": "x"}))
    assert "member_id" in str(call(mcp, {"action": "approve", "week": "2026-11-30"}))
    assert "entries" in str(call(mcp, {"action": "set_week"}))
    assert not calls


def test_activities_and_osi_mapping(mcp, calls):
    call(mcp, {"action": "add_activity", "project_id": PROJECT, "preset": "presales"})
    assert calls[-1][0] == "POST" and calls[-1][1].endswith(f"/projects/{PROJECT}/timesheets/activities/")
    assert calls[-1][2] == {"preset": "presales"}

    call(mcp, {"action": "update_activity", "project_id": PROJECT, "activity_id": "a1", "is_active": False})
    assert calls[-1][0] == "PATCH" and calls[-1][1].endswith("/timesheets/activities/a1/")
    assert calls[-1][2] == {"is_active": False}

    call(mcp, {"action": "set_osi_mapping", "project_id": PROJECT, "osi_project": "HAEA"})
    method, url, body, _ = calls[-1]
    assert method == "PUT" and url.endswith("/timesheets/osi/")
    assert body == {"osi_project": "HAEA", "osi_task": "Keep"}  # the task it was not asked to change is kept


def test_work_log_tool_is_gone(mcp):
    tools = asyncio.new_event_loop().run_until_complete(mcp.list_tools())
    names = {tool.name for tool in tools}
    assert "timesheet" in names and "work_log" not in names
