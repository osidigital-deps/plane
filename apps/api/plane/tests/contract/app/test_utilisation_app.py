# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for team utilisation (fork feature): admins track billability per person per month."""

from datetime import date

import pytest
from rest_framework.test import APIClient

from plane.db.models import User, UtilisationEntry, UtilisationPerson, Workspace, WorkspaceMember


def _u(slug):
    return f"/api/workspaces/{slug}/utilisation"


@pytest.fixture
def member(db, workspace):
    user = User.objects.create_user(email="dev@example.com", username="dev")
    WorkspaceMember.objects.create(workspace=workspace, member=user, role=15)
    return user


@pytest.fixture
def member_client(member):
    client = APIClient()
    client.force_authenticate(user=member)
    return client


def _setup(client, slug, member, start="2026-10-13"):
    person = client.post(
        f"{_u(slug)}/people/", {"member_id": str(member.id), "start_date": start, "target_pct": 85}, format="json"
    )
    assert person.status_code == 201, person.content
    acme = client.post(f"{_u(slug)}/projects/", {"name": "Acme", "kind": "delivery"}, format="json")
    bid = client.post(f"{_u(slug)}/projects/", {"name": "Bid", "kind": "presales"}, format="json")
    assert acme.status_code == 201 and bid.status_code == 201, (acme.content, bid.content)
    return person.json(), acme.json(), bid.json()


def _entry(client, slug, person, project, month, hours, is_forecast=False):
    return client.put(
        f"{_u(slug)}/entries/",
        {
            "person_id": person["id"],
            "project_id": project["id"],
            "month": month,
            "hours": hours,
            "is_forecast": is_forecast,
        },
        format="json",
    )


@pytest.mark.contract
class TestUtilisation:
    @pytest.mark.django_db
    def test_member_forbidden(self, member_client, workspace):
        assert member_client.get(f"{_u(workspace.slug)}/").status_code == 403

    @pytest.mark.django_db
    def test_year_roundtrip(self, session_client, workspace, member):
        person, acme, bid = _setup(session_client, workspace.slug, member)
        assert acme["billable"] is True and bid["billable"] is False
        assert person["target_pct"] == 85 and person["end_date"] is None
        saved = _entry(session_client, workspace.slug, person, acme, "2026-10-01", 40)
        assert saved.status_code == 200, saved.content

        body = session_client.get(f"{_u(workspace.slug)}/?fy=2026").json()
        assert body["fy"] == 2026 and body["settings"] == {
            "annual_hours": 2080,
            "fy_start_month": 4,
            "monthly_cap_hours": 168,
        }
        assert [p["member_id"] for p in body["people"]] == [str(member.id)]
        assert {p["name"]: p["entry_count"] for p in body["projects"]} == {"Acme": 1, "Bid": 0}
        (entry,) = body["entries"]
        assert entry == {
            "person_id": person["id"],
            "project_id": acme["id"],
            "month": "2026-10-01",
            "hours": "40.00",
            "is_forecast": False,
        }
        assert session_client.get(f"{_u(workspace.slug)}/?fy=2025").json()["entries"] == []

    @pytest.mark.django_db
    def test_entry_zero_deletes(self, session_client, workspace, member):
        person, acme, _ = _setup(session_client, workspace.slug, member)
        _entry(session_client, workspace.slug, person, acme, "2026-11-01", 40)
        _entry(session_client, workspace.slug, person, acme, "2026-11-01", 12.5, is_forecast=True)
        assert list(UtilisationEntry.objects.values_list("hours", "is_forecast")) == [(12.5, True)]
        assert _entry(session_client, workspace.slug, person, acme, "2026-11-01", 0).status_code == 200
        assert not UtilisationEntry.objects.exists()

    @pytest.mark.django_db
    def test_entry_outside_employment_rejected(self, session_client, workspace, member):
        person, acme, _ = _setup(session_client, workspace.slug, member)
        assert _entry(session_client, workspace.slug, person, acme, "2026-09-01", 10).status_code == 400
        assert (
            _entry(session_client, workspace.slug, person, acme, "2026-10-15", 10).status_code == 400
        )  # not a month start
        assert _entry(session_client, workspace.slug, person, acme, "2026-10-01", 800).status_code == 400
        assert not UtilisationEntry.objects.exists()

    @pytest.mark.django_db
    def test_delete_project_cascades(self, session_client, workspace, member):
        person, acme, _ = _setup(session_client, workspace.slug, member)
        _entry(session_client, workspace.slug, person, acme, "2026-10-01", 40)
        assert session_client.delete(f"{_u(workspace.slug)}/projects/{acme['id']}/").status_code == 204
        assert not UtilisationEntry.objects.exists()
        body = session_client.get(f"{_u(workspace.slug)}/?fy=2026").json()
        assert [p["name"] for p in body["projects"]] == ["Bid"]

    @pytest.mark.django_db
    def test_person_rules(self, session_client, workspace, member):
        person, _, _ = _setup(session_client, workspace.slug, member)
        again = session_client.post(
            f"{_u(workspace.slug)}/people/", {"member_id": str(member.id), "start_date": "2026-04-01"}, format="json"
        )
        assert again.status_code == 400
        outsider = User.objects.create_user(email="out@example.com", username="out")
        assert (
            session_client.post(
                f"{_u(workspace.slug)}/people/",
                {"member_id": str(outsider.id), "start_date": "2026-04-01"},
                format="json",
            ).status_code
            == 400
        )
        patched = session_client.patch(
            f"{_u(workspace.slug)}/people/{person['id']}/", {"target_pct": 60, "end_date": "2027-01-31"}, format="json"
        )
        assert patched.status_code == 200 and patched.json()["target_pct"] == 60
        assert (
            session_client.patch(
                f"{_u(workspace.slug)}/people/{person['id']}/", {"target_pct": 101}, format="json"
            ).status_code
            == 400
        )
        assert session_client.delete(f"{_u(workspace.slug)}/people/{person['id']}/").status_code == 204
        assert session_client.get(f"{_u(workspace.slug)}/?fy=2026").json()["people"] == []

    @pytest.mark.django_db
    def test_settings_patch(self, session_client, workspace):
        ok = session_client.patch(
            f"{_u(workspace.slug)}/settings/",
            {"fy_start_month": 1, "annual_hours": 1920, "monthly_cap_hours": 160},
            format="json",
        )
        assert ok.status_code == 200, ok.content
        body = session_client.get(f"{_u(workspace.slug)}/?fy=2026").json()
        assert body["settings"] == {"annual_hours": 1920, "fy_start_month": 1, "monthly_cap_hours": 160}
        assert (
            session_client.patch(f"{_u(workspace.slug)}/settings/", {"fy_start_month": 13}, format="json").status_code
            == 400
        )


@pytest.mark.contract
class TestUtilisationEdges:
    @pytest.mark.django_db
    def test_date_change_with_entries_outside(self, session_client, workspace, member):
        person, acme, _ = _setup(session_client, workspace.slug, member, start="2026-04-01")
        _entry(session_client, workspace.slug, person, acme, "2026-05-01", 40)
        _entry(session_client, workspace.slug, person, acme, "2027-02-01", 40, is_forecast=True)
        url = f"{_u(workspace.slug)}/people/{person['id']}/"
        refused = session_client.patch(url, {"end_date": "2027-01-31"}, format="json")
        assert refused.status_code == 400
        assert refused.json()["outside_entries"] == 1
        assert UtilisationEntry.objects.count() == 2
        moved = session_client.patch(url, {"end_date": "2027-01-31", "drop_outside": True}, format="json")
        assert moved.status_code == 200, moved.content
        assert list(UtilisationEntry.objects.values_list("month", flat=True)) == [date(2026, 5, 1)]

    @pytest.mark.django_db
    def test_zero_clears_even_outside_employment(self, session_client, workspace, member):
        person, acme, _ = _setup(session_client, workspace.slug, member, start="2026-04-01")
        _entry(session_client, workspace.slug, person, acme, "2026-05-01", 40)
        # an entry left outside by older data can always be cleared
        UtilisationPerson.objects.filter(pk=person["id"]).update(start_date=date(2026, 6, 1))
        assert _entry(session_client, workspace.slug, person, acme, "2026-05-01", 0).status_code == 200
        assert not UtilisationEntry.objects.exists()

    @pytest.mark.django_db
    def test_delete_person_cascades(self, session_client, workspace, member):
        person, acme, _ = _setup(session_client, workspace.slug, member)
        _entry(session_client, workspace.slug, person, acme, "2026-10-01", 40)
        assert session_client.delete(f"{_u(workspace.slug)}/people/{person['id']}/").status_code == 204
        assert not UtilisationEntry.objects.exists()

    @pytest.mark.django_db
    def test_january_year_filter(self, session_client, workspace, member):
        person, acme, _ = _setup(session_client, workspace.slug, member, start="2025-11-01")
        for month in ("2025-12-01", "2026-01-01", "2026-12-01", "2027-01-01"):
            _entry(session_client, workspace.slug, person, acme, month, 10)
        session_client.patch(f"{_u(workspace.slug)}/settings/", {"fy_start_month": 1}, format="json")
        body = session_client.get(f"{_u(workspace.slug)}/?fy=2026").json()
        assert [e["month"] for e in body["entries"]] == ["2026-01-01", "2026-12-01"]

    @pytest.mark.django_db
    def test_other_workspace_admin_cannot_touch(self, session_client, workspace, member):
        person, acme, _ = _setup(session_client, workspace.slug, member)
        _entry(session_client, workspace.slug, person, acme, "2026-10-01", 40)
        outsider = User.objects.create_user(email="admin2@example.com", username="admin2")
        other = Workspace.objects.create(name="Other", slug="other-ws", owner=outsider)
        WorkspaceMember.objects.create(workspace=other, member=outsider, role=20)
        client = APIClient()
        client.force_authenticate(user=outsider)
        base = _u(other.slug)
        assert client.patch(f"{base}/people/{person['id']}/", {"target_pct": 1}, format="json").status_code == 404
        assert client.delete(f"{base}/projects/{acme['id']}/").status_code == 404
        put = client.put(
            f"{base}/entries/",
            {"person_id": person["id"], "project_id": acme["id"], "month": "2026-10-01", "hours": 0},
            format="json",
        )
        assert put.status_code == 400
        assert UtilisationEntry.objects.count() == 1
        assert UtilisationPerson.objects.get(pk=person["id"]).target_pct == 85
