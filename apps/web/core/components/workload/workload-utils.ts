/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** Team workload: turn people's open work items into a day / week / month heat map. Dates are ISO strings. */

export type TWorkloadUnit = "day" | "week" | "month";

export type TWorkloadItem = {
  id: string;
  identifier: string;
  name: string;
  project_id: string;
  start_date: string | null;
  target_date: string | null;
  priority: string | null;
  lead_id: string | null;
  state: { name: string; group: string; color: string };
  assignee_ids: string[];
};

export type TBucket = {
  key: string;
  start: string;
  end: string;
  /** working days (Mon-Fri) in the bucket */
  workingDays: number;
};

export type TCell = {
  load: number;
  itemIds: string[];
  /** working days of work in the column, summed over its items (load = itemDays / the column's working days) */
  itemDays: number;
  /** work items the person leads (oversees) without being assigned; not counted in the load */
  ledIds: string[];
};

export type TMemberLoad = {
  cells: Record<string, TCell>;
  /** open work items with neither a start nor a due date */
  undatedIds: string[];
  /** average load over the visible range, for sorting */
  average: number;
};

const toDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const toIso = (date: Date) => date.toISOString().slice(0, 10);

export const addDays = (iso: string, days: number): string => {
  const date = toDate(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return toIso(date);
};

export const mondayOf = (iso: string): string => addDays(iso, -((toDate(iso).getUTCDay() + 6) % 7));

export const firstOfMonth = (iso: string): string => `${iso.slice(0, 7)}-01`;

export const addMonths = (iso: string, months: number): string => {
  const date = toDate(firstOfMonth(iso));
  date.setUTCMonth(date.getUTCMonth() + months);
  return toIso(date);
};

export const isWorkingDay = (iso: string): boolean => {
  const day = toDate(iso).getUTCDay();
  return day !== 0 && day !== 6;
};

/** Working days from start to end, both included (0 when end is before start). */
export const workingDaysBetween = (start: string, end: string): number => {
  if (end < start) return 0;
  let count = 0;
  for (let day = start; day <= end; day = addDays(day, 1)) if (isWorkingDay(day)) count += 1;
  return count;
};

/** How many columns each view shows, and where it starts relative to today. */
export const VIEW: Record<TWorkloadUnit, { count: number; lead: number }> = {
  day: { count: 42, lead: 1 }, // six weeks, starting the Monday before this week
  week: { count: 26, lead: 4 }, // half a year, starting four weeks back
  month: { count: 12, lead: 2 }, // a year, starting two months back
};

/** The first column of a view that contains `today`. */
export const viewStart = (unit: TWorkloadUnit, today: string): string => {
  if (unit === "month") return addMonths(today, -VIEW.month.lead);
  return addDays(mondayOf(today), -7 * VIEW[unit].lead);
};

/** Move a view's start by whole pages. */
export const shiftStart = (unit: TWorkloadUnit, start: string, pages: number): string => {
  if (unit === "month") return addMonths(start, pages * VIEW.month.count);
  return addDays(start, pages * (unit === "day" ? VIEW.day.count : 7 * VIEW.week.count));
};

export const buildBuckets = (unit: TWorkloadUnit, start: string, count = VIEW[unit].count): TBucket[] => {
  const buckets: TBucket[] = [];
  for (let index = 0; index < count; index++) {
    let from: string;
    let to: string;
    if (unit === "day") {
      from = to = addDays(start, index);
    } else if (unit === "week") {
      from = addDays(start, index * 7);
      to = addDays(from, 6);
    } else {
      from = addMonths(start, index);
      to = addDays(addMonths(from, 1), -1);
    }
    buckets.push({ key: from, start: from, end: to, workingDays: workingDaysBetween(from, to) });
  }
  return buckets;
};

/**
 * The days a work item takes someone's time: from its start to its due date (either one alone is a single
 * day). An open work item whose dates are already past is still on that person's plate, so it runs to today.
 */
export const itemSpan = (item: Pick<TWorkloadItem, "start_date" | "target_date">, today: string) => {
  let start = item.start_date ?? item.target_date;
  let end = item.target_date ?? item.start_date;
  if (!start || !end) return null;
  if (end < start) [start, end] = [end, start];
  if (end < today) end = today;
  return { start, end };
};

/**
 * Load per person per column: the number of their open work items running in parallel, averaged over the
 * working days of the column (so a week with one item all week and another for two days is 1.4).
 */
export const computeLoad = (
  items: TWorkloadItem[],
  memberIds: string[],
  buckets: TBucket[],
  today: string
): Record<string, TMemberLoad> => {
  const result: Record<string, TMemberLoad> = {};
  const sums: Record<string, Record<string, number>> = {};
  for (const memberId of memberIds) {
    result[memberId] = { cells: {}, undatedIds: [], average: 0 };
    sums[memberId] = {};
    for (const bucket of buckets)
      result[memberId].cells[bucket.key] = { load: 0, itemIds: [], itemDays: 0, ledIds: [] };
  }
  for (const item of items) {
    const span = itemSpan(item, today);
    const people = item.assignee_ids.filter((id) => result[id]);
    // the lead oversees it; when they are not also doing it, it shows apart and adds no load
    const lead = item.lead_id && result[item.lead_id] && !people.includes(item.lead_id) ? item.lead_id : null;
    if (span && lead) {
      for (const bucket of buckets) {
        if (span.start <= bucket.end && span.end >= bucket.start) result[lead].cells[bucket.key].ledIds.push(item.id);
      }
    }
    if (people.length === 0) continue;
    if (!span) {
      for (const id of people) result[id].undatedIds.push(item.id);
      continue;
    }
    // something planned only on a weekend still counts, as one day
    const weekendOnly = workingDaysBetween(span.start, span.end) === 0;
    for (const bucket of buckets) {
      const from = span.start > bucket.start ? span.start : bucket.start;
      const to = span.end < bucket.end ? span.end : bucket.end;
      if (to < from) continue;
      const days = weekendOnly ? 1 : workingDaysBetween(from, to);
      if (days === 0) continue;
      for (const id of people) {
        sums[id][bucket.key] = (sums[id][bucket.key] ?? 0) + days;
        result[id].cells[bucket.key].itemIds.push(item.id);
      }
    }
  }
  for (const memberId of memberIds) {
    let total = 0;
    let workingDays = 0;
    for (const bucket of buckets) {
      const sum = sums[memberId][bucket.key] ?? 0;
      result[memberId].cells[bucket.key].load = sum / Math.max(1, bucket.workingDays);
      result[memberId].cells[bucket.key].itemDays = sum;
      total += sum;
      workingDays += bucket.workingDays;
    }
    result[memberId].average = total / Math.max(1, workingDays);
  }
  return result;
};

/** The day a task added from a column starts: that day in the day view, otherwise today when the column
 * holds it, else the column's first working day (weekends roll forward to Monday). */
export const defaultStartFor = (bucket: TBucket, today: string): string => {
  let day = bucket.start <= today && today <= bucket.end ? today : bucket.start;
  if (bucket.start === bucket.end) return day;
  while (!isWorkingDay(day) && day < bucket.end) day = addDays(day, 1);
  return day;
};

/** Heat level 0 (free) to 5 (6 or more things at once). */
export const loadLevel = (load: number): number => {
  if (load <= 0) return 0;
  if (load <= 1) return 1;
  if (load <= 2) return 2;
  if (load <= 3) return 3;
  if (load <= 5) return 4;
  return 5;
};

export const LEVEL_LABELS = ["Free", "1", "2", "3", "4–5", "6+"];

/** One blue ramp, light to dark (checked with the palette validator: every step clears the surface);
 * on a dark surface it runs the other way so busier is always brighter. */
export const LEVEL_COLORS = {
  light: ["transparent", "#84b9f3", "#519ced", "#257de0", "#1b64be", "#0e3d7e"],
  dark: ["transparent", "#1757ac", "#2370cd", "#338ced", "#6aabf1", "#b6d5f8"],
} as const;

/** Whether text on a level's fill should be light. */
export const levelTextIsLight = (level: number, dark: boolean): boolean => (dark ? level <= 3 : level >= 3);

export const formatLoad = (load: number): string => {
  if (load <= 0) return "";
  const rounded = Math.round(load * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
};

/** The header band above the columns: months over days and weeks, years over months. */
export const groupBuckets = (
  unit: TWorkloadUnit,
  buckets: TBucket[]
): { key: string; label: string; span: number }[] => {
  const groups: { key: string; label: string; span: number }[] = [];
  for (const bucket of buckets) {
    // a week sits in the month of its Thursday, so a week starting 30 Nov counts as December
    const anchor = unit === "week" ? addDays(bucket.start, 3) : bucket.start;
    const key = unit === "month" ? anchor.slice(0, 4) : anchor.slice(0, 7);
    const last = groups[groups.length - 1];
    if (last?.key === key) last.span += 1;
    else
      groups.push({
        key,
        span: 1,
        label:
          unit === "month"
            ? key
            : toDate(`${key}-01`).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" }),
      });
  }
  return groups;
};

/** Alternating band for the weeks of the day view (0 or 1), so each Monday-to-Sunday reads as a block. */
export const weekBand = (iso: string): number => {
  const weeks = Math.floor((toDate(mondayOf(iso)).getTime() - toDate("2024-01-01").getTime()) / (7 * 86_400_000));
  return ((weeks % 2) + 2) % 2;
};

/** How a cell's number came about, in words: "1 work item for 2 of 5 working days". */
export const explainCell = (unit: TWorkloadUnit, cell: TCell, bucket: TBucket): string => {
  const items = cell.itemIds.length;
  if (!items) return "Free";
  const noun = `${items} work ${items === 1 ? "item" : "items"}`;
  if (unit === "day") return `${noun} in parallel`;
  const days = Math.round(cell.itemDays * 10) / 10;
  const working = bucket.workingDays;
  if (items === 1) return `${noun} for ${days} of ${working} working days → ${formatLoad(cell.load)} on average`;
  return `${noun}, ${days} days of work over ${working} working days → ${formatLoad(cell.load)} on average`;
};

export const bucketLabel = (unit: TWorkloadUnit, bucket: TBucket): string => {
  const date = toDate(bucket.start);
  if (unit === "day") return date.toLocaleDateString(undefined, { day: "numeric", timeZone: "UTC" });
  if (unit === "week") return date.toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
  return date.toLocaleDateString(undefined, { month: "short", timeZone: "UTC" });
};

export const bucketTitle = (unit: TWorkloadUnit, bucket: TBucket): string => {
  const options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" };
  if (unit === "day") return toDate(bucket.start).toLocaleDateString(undefined, { ...options, weekday: "short" });
  if (unit === "month")
    return toDate(bucket.start).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
  return `Week of ${toDate(bucket.start).toLocaleDateString(undefined, options)}`;
};

export const todayIso = (): string => {
  const now = new Date();
  return toIso(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
};
