/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** Counts for one slice (the whole project, a lead's work items, or one person's) over the window. */
export type TTeamMetricsCounts = {
  incoming: number;
  completed: number;
  open: number;
  /** work items whose due date fell in the window */
  due: number;
  on_time: number;
  /** late even after the days spent on hold are added to the due date */
  delayed: number;
  /** late against the original due date, but on time once hold days are added */
  reprioritized: number;
  avg_days_late: number | null;
  /** (on time + re-prioritized) / due */
  on_time_rate: number | null;
  on_hold_now: number;
  /** holds that started in the window */
  holds: number;
  held_days: number;
  /** average work items in progress at once while something was in progress */
  avg_parallel: number;
  peak_parallel: number;
};

export type TTeamMetricsLeadRow = TTeamMetricsCounts & { lead_id: string | null; team_size: number };
export type TTeamMetricsPersonRow = TTeamMetricsCounts & { assignee_id: string };

export type TTeamMetricsHold = {
  issue_id: string;
  identifier: string;
  name: string;
  lead_id: string | null;
  assignee_ids: string[];
  held_for: { id: string; identifier: string; name: string } | null;
  started_at: string;
  ended_at: string | null;
  days: number;
};

export type TTeamMetricsWeek = {
  week_start: string;
  incoming: number;
  completed: number;
  delayed: number;
  holds: number;
};

export type TTeamMetrics = {
  days: number;
  lead_id: string | null;
  hold_state: string;
  hold_state_exists: boolean;
  totals: TTeamMetricsCounts;
  weekly: TTeamMetricsWeek[];
  leads: TTeamMetricsLeadRow[];
  people: TTeamMetricsPersonRow[];
  holds: TTeamMetricsHold[];
};
