/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/**
 * Pure helpers for the Planner (sheet + timeline). No React, no stores, so they can be unit tested.
 * Dates are handled as whole days (UTC day numbers) to avoid timezone drift on the bars.
 */

export type TPlannerGroupKey = "lead" | "assignee" | "state" | "state_group" | "priority" | "type";

export type TPlannerIssue = {
  id: string;
  name: string;
  sequence_id: number;
  state_id: string | null;
  priority: string | null;
  type_id: string | null;
  lead_id?: string | null;
  held_for_id?: string | null;
  assignee_ids: string[];
  start_date: string | null;
  target_date: string | null;
  completed_at: string | null;
  sort_order: number;
};

export type TPlannerStateInfo = { name: string; group: string; color: string };

export type TBarStatus = "done" | "cancelled" | "on_hold" | "late" | "due_soon" | "in_progress" | "planned";

export type TPlannerRollup = {
  total: number;
  done: number;
  late: number;
  onHold: number;
  start: number | null;
  end: number | null;
};

export type TPlannerGroupRow = {
  kind: "group";
  key: string;
  groupBy: TPlannerGroupKey;
  value: string;
  depth: number;
  rollup: TPlannerRollup;
  collapsed: boolean;
};

export type TPlannerIssueRow = { kind: "issue"; key: string; issue: TPlannerIssue; depth: number };

export type TPlannerRow = TPlannerGroupRow | TPlannerIssueRow;

export const NONE_VALUE = "None";
const DAY_MS = 86_400_000;

/** "2026-12-04" -> UTC day number; null for empty or malformed input. */
export const toDay = (value: string | null | undefined): number | null => {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return null;
  return Math.floor(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY_MS);
};

/** UTC day number -> "2026-12-04" */
export const fromDay = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** Today as a day number in the viewer's own calendar. */
export const todayDay = (now: Date = new Date()): number =>
  Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS);

export const isWeekend = (day: number): boolean => {
  const weekday = new Date(day * DAY_MS).getUTCDay();
  return weekday === 0 || weekday === 6;
};

export const isOnHoldName = (name: string | undefined | null): boolean =>
  (name ?? "").trim().toLowerCase() === "on hold";

/** Values an issue contributes to a grouping; an issue with two assignees sits under both. */
export const groupValues = (
  issue: TPlannerIssue,
  groupBy: TPlannerGroupKey,
  states: Record<string, TPlannerStateInfo>
): string[] => {
  switch (groupBy) {
    case "lead":
      return [issue.lead_id || NONE_VALUE];
    case "assignee":
      return issue.assignee_ids?.length ? [...issue.assignee_ids] : [NONE_VALUE];
    case "state":
      return [issue.state_id || NONE_VALUE];
    case "state_group":
      return [(issue.state_id && states[issue.state_id]?.group) || NONE_VALUE];
    case "priority":
      return [issue.priority || "none"];
    case "type":
      return [issue.type_id || NONE_VALUE];
    default:
      return [NONE_VALUE];
  }
};

export const barStatus = (issue: TPlannerIssue, state: TPlannerStateInfo | undefined, today: number): TBarStatus => {
  if (state?.group === "completed") return "done";
  if (state?.group === "cancelled") return "cancelled";
  if (isOnHoldName(state?.name)) return "on_hold";
  const due = toDay(issue.target_date);
  if (due !== null && due < today) return "late";
  if (due !== null && due - today <= 2 && state?.group !== "started") return "due_soon";
  if (state?.group === "started") return "in_progress";
  return "planned";
};

export const emptyRollup = (): TPlannerRollup => ({ total: 0, done: 0, late: 0, onHold: 0, start: null, end: null });

export const addToRollup = (
  rollup: TPlannerRollup,
  issue: TPlannerIssue,
  state: TPlannerStateInfo | undefined,
  today: number
): void => {
  rollup.total += 1;
  const status = barStatus(issue, state, today);
  if (status === "done") rollup.done += 1;
  if (status === "late") rollup.late += 1;
  if (status === "on_hold") rollup.onHold += 1;
  const start = toDay(issue.start_date) ?? toDay(issue.target_date);
  const end = toDay(issue.target_date) ?? toDay(issue.start_date);
  if (start !== null) rollup.start = rollup.start === null ? start : Math.min(rollup.start, start);
  if (end !== null) rollup.end = rollup.end === null ? end : Math.max(rollup.end, end);
};

type TBuildOptions = {
  levels: TPlannerGroupKey[];
  states: Record<string, TPlannerStateInfo>;
  collapsed: Set<string>;
  today: number;
  /** order of group values per grouping; values not listed go last, in first-seen order */
  orderOf?: (groupBy: TPlannerGroupKey, value: string) => number;
};

/**
 * Flatten issues into rows for the sheet and the timeline: nested group headers (with rollups)
 * followed by their issues. Collapsed groups keep their header and hide what is below it.
 */
export const buildRows = (issues: TPlannerIssue[], options: TBuildOptions): TPlannerRow[] => {
  const { levels, states, collapsed, today, orderOf } = options;
  const rows: TPlannerRow[] = [];

  const walk = (subset: TPlannerIssue[], depth: number, path: string) => {
    if (depth >= levels.length) {
      for (const issue of subset) rows.push({ kind: "issue", key: `${path}/i:${issue.id}`, issue, depth });
      return;
    }
    const groupBy = levels[depth];
    const buckets = new Map<string, TPlannerIssue[]>();
    for (const issue of subset) {
      for (const value of groupValues(issue, groupBy, states)) {
        if (!buckets.has(value)) buckets.set(value, []);
        buckets.get(value)!.push(issue);
      }
    }
    const values = [...buckets.keys()];
    if (orderOf) {
      const firstSeen = new Map(values.map((value, index) => [value, index]));
      values.sort((a, b) => {
        // "None" always last
        if (a === NONE_VALUE || a === "none") return 1;
        if (b === NONE_VALUE || b === "none") return -1;
        return orderOf(groupBy, a) - orderOf(groupBy, b) || firstSeen.get(a)! - firstSeen.get(b)!;
      });
    }
    for (const value of values) {
      const members = buckets.get(value)!;
      const key = `${path}/${groupBy}:${value}`;
      const rollup = emptyRollup();
      for (const issue of members)
        addToRollup(rollup, issue, issue.state_id ? states[issue.state_id] : undefined, today);
      const isCollapsed = collapsed.has(key);
      rows.push({ kind: "group", key, groupBy, value, depth, rollup, collapsed: isCollapsed });
      if (!isCollapsed) walk(members, depth + 1, key);
    }
  };

  walk(issues, 0, "");
  return rows;
};

/** First and last day the timeline should show: the work plus some room, always including today. */
export const timelineRange = (
  issues: TPlannerIssue[],
  today: number,
  padBefore = 7,
  padAfter = 21
): [number, number] => {
  let min = today;
  let max = today;
  for (const issue of issues) {
    for (const day of [toDay(issue.start_date), toDay(issue.target_date)]) {
      if (day === null) continue;
      min = Math.min(min, day);
      max = Math.max(max, day);
    }
  }
  return [min - padBefore, max + padAfter];
};

export type TDragMode = "move" | "start" | "end";

/** New [start, end] after dragging a bar by `delta` days. Keeps start <= end. */
export const shiftDates = (
  start: number | null,
  end: number | null,
  delta: number,
  mode: TDragMode
): [number | null, number | null] => {
  if (delta === 0) return [start, end];
  if (mode === "move") return [start === null ? null : start + delta, end === null ? null : end + delta];
  if (mode === "start") {
    if (start === null) return [start, end];
    const next = start + delta;
    return [end !== null ? Math.min(next, end) : next, end];
  }
  if (end === null) return [start, end];
  const next = end + delta;
  return [start, start !== null ? Math.max(next, start) : next];
};

/** Working days between two days, inclusive (Mon-Fri). */
export const workingDays = (start: number | null, end: number | null): number | null => {
  if (start === null || end === null || end < start) return null;
  let count = 0;
  for (let day = start; day <= end; day++) if (!isWeekend(day)) count++;
  return count;
};
