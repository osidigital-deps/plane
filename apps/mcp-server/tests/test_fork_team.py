"""OSI fork: the team tool reads the fork's workload and metrics endpoints with the right parameters."""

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


class FakeResponse:
    status_code = 200
    reason = "OK"
    headers = {"content-type": "application/json"}

    def __init__(self):
        self.content = b'{"days": 30}'
        self.text = self.content.decode()

    def json(self):
        return json.loads(self.text)


@pytest.fixture
def calls(monkeypatch):
    seen = []

    def get(self, url, headers=None, params=None, timeout=None, **_):
        seen.append((url, params))
        return FakeResponse()

    monkeypatch.setattr(requests.Session, "get", get)
    return seen


@pytest.fixture(scope="module")
def mcp():
    from plane_mcp.tools import register_tools

    server = FastMCP("fork-team")
    register_tools(server)
    return server


def call(mcp, args):
    return asyncio.new_event_loop().run_until_complete(mcp.call_tool("team", args))


def test_workload(mcp, calls):
    call(mcp, {"action": "workload"})
    assert calls[-1] == (calls[-1][0], None) and calls[-1][0].endswith(f"/workspaces/{WS}/workload/")
    call(mcp, {"action": "workload", "project_ids": ["a", "b"]})
    assert calls[-1][1] == {"projects": "a,b"}


def test_project_metrics(mcp, calls):
    call(mcp, {"action": "team_metrics", "project_id": PROJECT, "days": 14, "lead_id": "u1"})
    url, params = calls[-1]
    assert url.endswith(f"/projects/{PROJECT}/team-metrics/") and params == {"days": 14, "lead_id": "u1"}
    call(mcp, {"action": "dora_metrics", "project_id": PROJECT})
    assert calls[-1][0].endswith(f"/projects/{PROJECT}/dora-metrics/") and calls[-1][1] is None


def test_bad_window_and_missing_project(mcp, calls):
    assert "days" in str(call(mcp, {"action": "dora_metrics", "project_id": PROJECT, "days": 14}))
    assert "project_id" in str(call(mcp, {"action": "team_metrics"}))
    assert not calls
