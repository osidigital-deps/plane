/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/**
 * Pure helpers for the Planner (sheet + timeline). No React, no stores, so they can be unit tested.
 * Dates are handled as whole days (UTC day numbers) to avoid timezone drift on the bars.
 */

export type TPlannerGroupKey =
  | "lead"
  | "reviewer"
  | "assignee"
  | "state"
  | "state_group"
  | "priority"
  | "type"
  | "parent"
  | "module";

export type TPlannerIssue = {
  id: string;
  name: string;
  sequence_id: number;
  state_id: string | null;
  priority: string | null;
  type_id: string | null;
  lead_id?: string | null;
  reviewer_id?: string | null;
  held_for_id?: string | null;
  parent_id?: string | null;
  module_ids?: string[] | null;
  assignee_ids: string[];
  start_date: string | null;
  target_date: string | null;
  completed_at: string | null;
  actual_end_date?: string | null;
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
  /** every work item under this group, collapsed or not (for selecting the whole group) */
  issueIds: string[];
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

/**
 * The top-level work item ("epic") each work item belongs to: a parent maps to itself, its sub-items
 * (at any depth) to it. Work items with no parent and no sub-items are left out.
 */
/** Work items that have sub-items here (epics): headers when grouping by parent, left out of every other view. */
export const parentIdsOf = (issues: Pick<TPlannerIssue, "id" | "parent_id">[]): Set<string> => {
  const ids = new Set(issues.map((issue) => issue.id));
  return new Set(issues.map((issue) => issue.parent_id).filter((id): id is string => !!id && ids.has(id)));
};

export const epicRoots = (issues: Pick<TPlannerIssue, "id" | "parent_id">[]): Map<string, string> => {
  const parentOf = new Map(issues.map((issue) => [issue.id, issue.parent_id ?? null]));
  const roots = new Map<string, string>();
  for (const issue of issues) {
    if (!issue.parent_id) continue;
    let root = issue.id;
    const seen = new Set<string>();
    // climb while the parent is a work item of this project (and guard against cycles)
    while (!seen.has(root)) {
      seen.add(root);
      const parent = parentOf.get(root);
      if (!parent || !parentOf.has(parent)) break;
      root = parent;
    }
    if (root === issue.id) continue; // the parent lives elsewhere; nothing to group under here
    roots.set(issue.id, root);
    roots.set(root, root);
  }
  return roots;
};

/** Values an issue contributes to a grouping; an issue with two assignees sits under both. */
export const groupValues = (
  issue: TPlannerIssue,
  groupBy: TPlannerGroupKey,
  states: Record<string, TPlannerStateInfo>,
  roots?: Map<string, string>
): string[] => {
  switch (groupBy) {
    case "parent":
      return [roots?.get(issue.id) ?? NONE_VALUE];
    case "module":
      return issue.module_ids?.length ? [...issue.module_ids] : [NONE_VALUE];
    case "lead":
      return [issue.lead_id || NONE_VALUE];
    case "reviewer":
      return [issue.reviewer_id || NONE_VALUE];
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

/** The reviewer filter value that stands for the signed-in user ("Reviewing: me"). */
export const REVIEWING_ME = "me";

/**
 * Whether a work item passes the reviewer filter: no filter lets everything through, REVIEWING_ME
 * keeps what the signed-in user reviews, any other value keeps what that person reviews.
 */
export const matchesReviewerFilter = (
  issue: Pick<TPlannerIssue, "reviewer_id">,
  filter: string | null,
  currentUserId: string | null | undefined
): boolean => {
  if (!filter) return true;
  const reviewerId = filter === REVIEWING_ME ? currentUserId : filter;
  return !!reviewerId && issue.reviewer_id === reviewerId;
};

/** Everyone who reviews at least one of the work items, once each, in first-seen order. */
export const reviewerIdsOf = (issues: Pick<TPlannerIssue, "reviewer_id">[]): string[] => [
  ...new Set(issues.map((issue) => issue.reviewer_id).filter((id): id is string => !!id)),
];

/** Everyone who leads or is assigned to one of the work items, the busiest first (for the avatar filter). */
export const peopleOf = (issues: Pick<TPlannerIssue, "lead_id" | "assignee_ids">[]): string[] => {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    const people = new Set([...(issue.assignee_ids ?? []), ...(issue.lead_id ? [issue.lead_id] : [])]);
    for (const id of people) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  // oxlint-disable-next-line unicorn/no-array-sort -- sorting a fresh copy
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id]) => id);
};

/** With people picked, a work item shows when any of them leads it or is assigned to it. */
export const matchesPeople = (
  issue: Pick<TPlannerIssue, "lead_id" | "assignee_ids">,
  people: ReadonlySet<string>
): boolean =>
  people.size === 0 ||
  (!!issue.lead_id && people.has(issue.lead_id)) ||
  (issue.assignee_ids ?? []).some((id) => people.has(id));

/** A light wash of the priority's colour for urgent and high work items; medium and low get only their icon. */
export const priorityTint = (priority: string | null | undefined): string | undefined =>
  priority === "urgent" || priority === "high"
    ? `linear-gradient(color-mix(in oklch, var(--priority-${priority}) 13%, transparent), color-mix(in oklch, var(--priority-${priority}) 13%, transparent))`
    : undefined;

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

/** How a status looks, on the timeline bars and the phone cards. */
export const BAR_STYLE: Record<TBarStatus, { fill: string; label: string }> = {
  done: { fill: "#46A758", label: "Done" },
  cancelled: { fill: "#9AA4BC", label: "Cancelled" },
  on_hold: { fill: "#8B5CF6", label: "On hold" },
  late: { fill: "#E5484D", label: "Late" },
  due_soon: { fill: "#F76B15", label: "Due in 2 days, not started" },
  in_progress: { fill: "#3E63DD", label: "In progress" },
  planned: { fill: "#8D95A5", label: "Planned" },
};

/** The one-click groupings offered above the planner. */
export const PRESETS: { label: string; levels: TPlannerGroupKey[] }[] = [
  { label: "Lead → Assignee", levels: ["lead", "assignee"] },
  { label: "Lead → State", levels: ["lead", "state"] },
  { label: "Parent → Assignee", levels: ["parent", "assignee"] },
  { label: "Assignee", levels: ["assignee"] },
  { label: "State", levels: ["state"] },
  { label: "Flat", levels: [] },
];

/** Where a work item stands against its dates, in one short note: shown on a phone instead of a bar. */
export type TDueNote =
  | { kind: "done"; day: number | null; late: boolean }
  | { kind: "cancelled" }
  | { kind: "late"; days: number }
  | { kind: "due"; days: number }
  | { kind: "starts"; day: number }
  | { kind: "undated" };

export const dueNote = (issue: TPlannerIssue, status: TBarStatus, today: number): TDueNote => {
  const start = toDay(issue.start_date);
  const end = toDay(issue.target_date);
  if (status === "done") {
    const actual = toDay(issue.actual_end_date);
    return { kind: "done", day: actual, late: actual !== null && end !== null && actual > end };
  }
  if (status === "cancelled") return { kind: "cancelled" };
  if (end !== null) return end < today ? { kind: "late", days: today - end } : { kind: "due", days: end - today };
  if (start !== null) return { kind: "starts", day: start };
  return { kind: "undated" };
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
  /** the epic each work item belongs to, for grouping by parent (see epicRoots) */
  roots?: Map<string, string>;
  /** order of the work items under the last grouping: keys compared in turn, lower first; ties keep their order */
  issueRank?: (issue: TPlannerIssue) => number[];
};

const compareKeys = (a: number[], b: number[]): number => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
};

/** A stable sort by rank keys: equal ranks keep the order they came in. */
const sortByRank = <T>(items: T[], rank: (item: T) => number[]): T[] => {
  const ranked = items.map((item, index) => ({ item, index, rank: rank(item) }));
  // oxlint-disable-next-line unicorn/no-array-sort -- sorting a fresh copy
  ranked.sort((a, b) => compareKeys(a.rank, b.rank) || a.index - b.index);
  return ranked.map(({ item }) => item);
};

export const PRIORITY_ORDER = ["urgent", "high", "medium", "low", "none"];

/** How work items are ordered under the last grouping. */
export type TPlannerSort = "mine" | "priority" | "due";

export const SORTS: { key: TPlannerSort; label: string }[] = [
  { key: "mine", label: "Mine first" },
  { key: "priority", label: "Priority" },
  { key: "due", label: "Due date" },
];

/** The sort keys of a work item: priority or due date first when sorting by them, then your own work first. */
export const sortKeys = (
  issue: Pick<TPlannerIssue, "assignee_ids" | "priority" | "target_date">,
  sort: TPlannerSort,
  meId: string | null | undefined,
  peopleRank: ReadonlyMap<string, number>
): number[] => {
  const mine = assigneeRank(issue, meId, peopleRank);
  if (sort === "priority") {
    const index = PRIORITY_ORDER.indexOf(issue.priority ?? "none");
    return [index < 0 ? PRIORITY_ORDER.length : index, mine];
  }
  if (sort === "due") return [toDay(issue.target_date) ?? Number.MAX_SAFE_INTEGER, mine];
  return [mine];
};

/**
 * Where a work item sits by assignee: the signed-in person's own first, then by its first-ranked assignee
 * (people in the order given), unassigned last.
 */
export const assigneeRank = (
  issue: Pick<TPlannerIssue, "assignee_ids">,
  meId: string | null | undefined,
  peopleRank: ReadonlyMap<string, number>
): number => {
  const ids = issue.assignee_ids ?? [];
  if (meId && ids.includes(meId)) return -1;
  if (ids.length === 0) return Number.MAX_SAFE_INTEGER;
  return Math.min(...ids.map((id) => peopleRank.get(id) ?? 1e9));
};

/** People with the signed-in person moved to the front. */
export const meFirst = (ids: string[], meId: string | null | undefined): string[] =>
  meId && ids.includes(meId) ? [meId, ...ids.filter((id) => id !== meId)] : ids;

/**
 * Flatten issues into rows for the sheet and the timeline: nested group headers (with rollups)
 * followed by their issues. Collapsed groups keep their header and hide what is below it.
 */
export const buildRows = (issues: TPlannerIssue[], options: TBuildOptions): TPlannerRow[] => {
  const { levels, states, collapsed, today, orderOf, roots, issueRank } = options;
  const rows: TPlannerRow[] = [];

  const walk = (subset: TPlannerIssue[], depth: number, path: string) => {
    if (depth >= levels.length) {
      // under a parent group, the parent itself comes first, then its sub-items
      const epic = /\/parent:([^/]+)/.exec(path)?.[1];
      const ranked = issueRank ? sortByRank(subset, issueRank) : subset;
      const ordered = epic ? [...ranked.filter((i) => i.id === epic), ...ranked.filter((i) => i.id !== epic)] : ranked;
      for (const issue of ordered) rows.push({ kind: "issue", key: `${path}/i:${issue.id}`, issue, depth });
      return;
    }
    const groupBy = levels[depth];
    const buckets = new Map<string, TPlannerIssue[]>();
    for (const issue of subset) {
      for (const value of groupValues(issue, groupBy, states, roots)) {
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
      rows.push({
        kind: "group",
        key,
        groupBy,
        value,
        depth,
        rollup,
        collapsed: isCollapsed,
        issueIds: members.map((issue) => issue.id),
      });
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

export const MIN_COLUMN_WIDTH = 48;
export const MAX_COLUMN_WIDTH = 640;

/** Keep a dragged column width within sensible bounds, in whole pixels. */
export const clampColumnWidth = (width: number): number =>
  Math.round(Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, width)));

export const MIN_SHEET_WIDTH = 200;
export const MIN_TIMELINE_WIDTH = 120;

/**
 * How wide the sheet shows, for the divider between the sheet and the timeline. The sheet is a window onto
 * its columns: dragging the divider hides or shows columns on the right (they scroll into view sideways)
 * instead of squeezing them. Never wider than its columns, never narrower than `least` (the pinned work item
 * column, so titles are never cut by the divider) or MIN_SHEET_WIDTH, and some of the timeline always shows.
 * `view` is the width of the whole area (0 while unknown).
 */
export const clampSheetWidth = (width: number, columnsWidth: number, view: number, least = 0): number => {
  const floor = Math.max(MIN_SHEET_WIDTH, least);
  const roomLeft = view > 0 ? view - MIN_TIMELINE_WIDTH : Number.POSITIVE_INFINITY;
  const upper = Math.min(columnsWidth, Math.max(floor, roomLeft));
  const lower = Math.min(floor, columnsWidth);
  return Math.round(Math.min(upper, Math.max(lower, width)));
};

/** Width of every column: the saved one if there is a valid one, else the default. */
export const resolveColumnWidths = (
  columns: readonly { key: string; width: number }[],
  saved: Record<string, number> | undefined
): Record<string, number> => {
  const widths: Record<string, number> = {};
  for (const column of columns) {
    const value = saved?.[column.key];
    widths[column.key] = typeof value === "number" && Number.isFinite(value) ? clampColumnWidth(value) : column.width;
  }
  return widths;
};

/**
 * Which top-level group each row falls in (0, 1, 2, ... in display order), so the sheet can colour
 * each one; -1 when nothing is grouped.
 */
export const topGroupBands = (rows: TPlannerRow[]): number[] => {
  let band = -1;
  return rows.map((row) => {
    if (row.kind === "group" && row.depth === 0) band += 1;
    return band;
  });
};

/** Distinct, calm colours for the top-level groups; they repeat after the last one. */
export const BAND_COLORS = [
  "#3E63DD",
  "#12A594",
  "#E5484D",
  "#F76B15",
  "#8E4EC6",
  "#0090FF",
  "#D6409F",
  "#978365",
  "#30A46C",
  "#6E56CF",
] as const;

export const bandColor = (band: number): string | null => (band < 0 ? null : BAND_COLORS[band % BAND_COLORS.length]);

/** Work item ids shown between two rows (inclusive), in display order: shift-click selection. */
export const idsBetween = (rows: TPlannerRow[], fromId: string, toId: string): string[] => {
  const ids = rows.flatMap((row) => (row.kind === "issue" ? [row.issue.id] : []));
  const a = ids.indexOf(fromId);
  const b = ids.indexOf(toId);
  if (a < 0 || b < 0) return b < 0 ? [] : [toId];
  return [...new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1))];
};

/** Select or unselect a set of ids: all of them on when any is off, otherwise all off. */
export const toggleMany = (selected: ReadonlySet<string>, ids: string[]): Set<string> => {
  const next = new Set(selected);
  const allOn = ids.length > 0 && ids.every((id) => next.has(id));
  for (const id of ids) {
    if (allOn) next.delete(id);
    else next.add(id);
  }
  return next;
};

export type TAssigneeMode = "add" | "replace" | "remove";

/** Assignees after a bulk change. */
export const applyAssignees = (current: string[], picked: string[], mode: TAssigneeMode): string[] => {
  if (mode === "replace") return [...picked];
  if (mode === "remove") return current.filter((id) => !picked.includes(id));
  return [...new Set([...current, ...picked])];
};

/** Run async work over items a few at a time; resolves with the items that failed. */
export const runInBatches = async <T>(items: T[], size: number, work: (item: T) => Promise<unknown>): Promise<T[]> => {
  const failed: T[] = [];
  for (let i = 0; i < items.length; i += size) {
    const batch = items.slice(i, i + size);
    // batches run one after another so the server is not flooded
    // oxlint-disable-next-line no-await-in-loop
    const results = await Promise.allSettled(batch.map((item) => work(item)));
    results.forEach((result, index) => {
      if (result.status === "rejected") failed.push(batch[index]);
    });
  }
  return failed;
};
