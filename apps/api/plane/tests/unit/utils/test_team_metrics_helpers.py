# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Unit tests for the pure helpers behind team metrics (fork feature)."""

from datetime import date, datetime, timedelta, timezone

import pytest

from plane.app.views.issue.team_metrics import classify_due, concurrency, state_intervals

T0 = datetime(2026, 11, 1, 9, 0, tzinfo=timezone.utc)
STATES = {
    "todo": {"name": "Todo", "group": "unstarted"},
    "hold": {"name": "On hold", "group": "unstarted"},
    "doing": {"name": "In Progress", "group": "started"},
    "done": {"name": "Done", "group": "completed"},
}


def is_hold(state):
    return state is not None and state["name"] == "On hold"


def is_started(state):
    return state is not None and state["group"] == "started"


@pytest.mark.unit
class TestStateIntervals:
    def test_no_history_means_current_state_since_creation(self):
        now = T0 + timedelta(days=3)
        assert state_intervals(T0, "doing", [], now, is_started, STATES) == [(T0, now)]
        assert state_intervals(T0, "todo", [], now, is_started, STATES) == []

    def test_hold_between_two_working_spells(self):
        moves = [
            (T0 + timedelta(days=1), "todo", "doing"),
            (T0 + timedelta(days=2), "doing", "hold"),
            (T0 + timedelta(days=5), "hold", "doing"),
            (T0 + timedelta(days=6), "doing", "done"),
        ]
        now = T0 + timedelta(days=10)
        assert state_intervals(T0, "done", moves, now, is_hold, STATES) == [
            (T0 + timedelta(days=2), T0 + timedelta(days=5))
        ]
        assert state_intervals(T0, "done", moves, now, is_started, STATES) == [
            (T0 + timedelta(days=1), T0 + timedelta(days=2)),
            (T0 + timedelta(days=5), T0 + timedelta(days=6)),
        ]

    def test_still_on_hold_runs_to_now(self):
        moves = [(T0 + timedelta(days=1), "doing", "hold")]
        now = T0 + timedelta(days=4)
        assert state_intervals(T0, "hold", moves, now, is_hold, STATES) == [(T0 + timedelta(days=1), now)]


@pytest.mark.unit
class TestConcurrency:
    def test_nothing_in_progress(self):
        assert concurrency([], T0, T0 + timedelta(days=7)) == (0.0, 0)

    def test_back_to_back_work_is_not_parallel(self):
        spells = [(T0, T0 + timedelta(days=1)), (T0 + timedelta(days=1), T0 + timedelta(days=2))]
        assert concurrency(spells, T0, T0 + timedelta(days=7)) == (1.0, 1)

    def test_overlap_raises_average_and_peak(self):
        # two items together for one day, then one alone for one day: average 1.5 while busy, peak 2
        spells = [(T0, T0 + timedelta(days=2)), (T0, T0 + timedelta(days=1))]
        assert concurrency(spells, T0, T0 + timedelta(days=7)) == (1.5, 2)

    def test_clipped_to_window(self):
        spells = [(T0 - timedelta(days=10), T0 - timedelta(days=5))]
        assert concurrency(spells, T0, T0 + timedelta(days=7)) == (0.0, 0)


@pytest.mark.unit
class TestClassifyDue:
    def test_no_due_date_or_cancelled_is_not_counted(self):
        assert classify_due(None, None, T0, [], False) == (None, 0)
        assert classify_due(date(2026, 10, 1), None, T0, [], True) == (None, 0)

    def test_finished_on_time(self):
        assert classify_due(date(2026, 11, 1), T0, T0 + timedelta(days=5), [], False) == ("on_time", 0)

    def test_late_but_covered_by_hold_is_reprioritized(self):
        # due 1 Nov, finished 4 Nov, but 3 days on hold for something more urgent
        hold = [(T0 - timedelta(days=5), T0 - timedelta(days=2))]
        finished = T0 + timedelta(days=3)
        assert classify_due(date(2026, 11, 1), finished, finished, hold, False) == ("reprioritized", 0)

    def test_late_beyond_the_hold_is_delayed(self):
        hold = [(T0 - timedelta(days=5), T0 - timedelta(days=4))]  # one day on hold
        finished = T0 + timedelta(days=4)  # 5 Nov
        assert classify_due(date(2026, 11, 1), finished, finished, hold, False) == ("delayed", 3)

    def test_open_and_overdue_is_delayed(self):
        now = T0 + timedelta(days=2)
        assert classify_due(date(2026, 11, 1), None, now, [], False) == ("delayed", 2)
