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
  /** the day it was finished, for finished work; null while it is open */
  completed_on?: string | null;
};

export type TBucket = {
  key: string;
  start: string;
  end: string;
  /** working days (Mon-Fri) in the bucket */
  workingDays: number;
};

export type TDayCount = {
  date: string;
  /** open work items the person is doing that day (weekends only count work planned just for the weekend) */
  count: number;
  working: boolean;
  /** of those, how many are past their due date on this day */
  late: number;
  /** the most working days any of them is past due on this day (0 when none is late) */
  lateBy: number;
};

export type TCell = {
  /** the most work items the person is doing at once on any day of the column */
  peak: number;
  /** every day of the column, in order, with what runs that day */
  days: TDayCount[];
  itemIds: string[];
  /** work items the person leads (oversees) without being assigned; not counted in the load */
  ledIds: string[];
  /** counted work items that are past their due date somewhere in the column */
  lateIds: string[];
  /** the most working days a work item is past due in the column (its last late day), 0 when none */
  lateBy: number;
  /** of the late ones, those since finished (late); the rest are still open (overdue) */
  doneLateIds: string[];
  /** work items finished in this column on or before their due date */
  onTimeIds: string[];
  /** the most working days early among them (0 = finished on the due date) */
  earlyBy: number;
  /** work items closed in this column that never had a start or due date: no planned span, so no load */
  closedUndatedIds: string[];
};

export type TMemberLoad = {
  cells: Record<string, TCell>;
  /** open work items with neither a start nor a due date */
  undatedIds: string[];
  /** what runs today, whatever range is shown */
  today: { doing: number; leading: number; late: number };
  /** the highest peak over the columns shown */
  peak: number;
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

/** Working days from start to end, both included (0 when end is before start). Whole weeks are counted
 * in one step, so long overdue spans stay cheap. */
export const workingDaysBetween = (start: string, end: string): number => {
  if (end < start) return 0;
  const days = Math.round((toDate(end).getTime() - toDate(start).getTime()) / 86_400_000) + 1;
  let count = Math.floor(days / 7) * 5;
  const firstDay = toDate(start).getUTCDay();
  for (let offset = 0; offset < days % 7; offset++) {
    const day = (firstDay + offset) % 7;
    if (day !== 0 && day !== 6) count += 1;
  }
  return count;
};

/** Working days a work item is past its due date on `day`: 0 on or before the due date, and at least 1
 * after it (a Saturday right after a Friday due date is already late). */
export const daysLate = (dueDate: string | null, day: string): number => {
  if (!dueDate || day <= dueDate) return 0;
  return Math.max(1, workingDaysBetween(addDays(dueDate, 1), day));
};

/** The bucket key for work items with no start or due date. */
export const UNDATED = "undated";

/** How many columns each view shows, and where it starts relative to today. */
export const VIEW: Record<TWorkloadUnit, { count: number; lead: number }> = {
  day: { count: 30, lead: 0 }, // the next 30 days, starting today
  week: { count: 26, lead: 4 }, // half a year, starting four weeks back
  month: { count: 12, lead: 2 }, // a year, starting two months back
};

/** The first column of a view that contains `today`. */
export const viewStart = (unit: TWorkloadUnit, today: string): string => {
  if (unit === "month") return addMonths(today, -VIEW.month.lead);
  if (unit === "day") return addDays(today, -VIEW.day.lead);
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
 * A finished one ran from its start to the day it was finished, whatever its due date said.
 */
export const itemSpan = (
  item: Pick<TWorkloadItem, "start_date" | "target_date"> & { completed_on?: string | null },
  today: string
) => {
  if (item.completed_on) {
    const end = item.completed_on;
    const start = item.start_date ?? item.target_date ?? end;
    return { start: start < end ? start : end, end };
  }
  let start = item.start_date ?? item.target_date;
  let end = item.target_date ?? item.start_date;
  if (!start || !end) return null;
  if (end < start) [start, end] = [end, start];
  if (end < today) end = today;
  return { start, end };
};

/** Working days a work item was finished ahead of its due date: 0 on the due date, null when it was late or
 * has no due date or isn't finished. */
export const daysEarly = (item: Pick<TWorkloadItem, "target_date"> & { completed_on?: string | null }) => {
  if (!item.completed_on || !item.target_date || item.completed_on > item.target_date) return null;
  return workingDaysBetween(addDays(item.completed_on, 1), item.target_date);
};

/**
 * Load per person per column: how many of their open work items run on each day, and the most at once
 * (so a week with one item all week and another for two days peaks at 2).
 */
export const computeLoad = (
  items: TWorkloadItem[],
  memberIds: string[],
  buckets: TBucket[],
  today: string
): Record<string, TMemberLoad> => {
  const result: Record<string, TMemberLoad> = {};
  for (const memberId of memberIds) {
    result[memberId] = { cells: {}, undatedIds: [], today: { doing: 0, leading: 0, late: 0 }, peak: 0 };
    for (const bucket of buckets) {
      const days: TDayCount[] = [];
      for (let day = bucket.start; day <= bucket.end; day = addDays(day, 1))
        days.push({ date: day, count: 0, working: isWorkingDay(day), late: 0, lateBy: 0 });
      result[memberId].cells[bucket.key] = {
        peak: 0,
        days,
        itemIds: [],
        ledIds: [],
        lateIds: [],
        lateBy: 0,
        doneLateIds: [],
        onTimeIds: [],
        earlyBy: 0,
        closedUndatedIds: [],
      };
    }
  }
  for (const item of items) {
    const span = itemSpan(item, today);
    const people = item.assignee_ids.filter((id) => result[id]);
    const doneOn = item.completed_on ?? null;
    const finished = !!doneOn;
    // finished work is history: it isn't on anyone's plate today
    const runsToday = !finished && !!span && span.start <= today && today <= span.end;
    const early = daysEarly(item);
    // the lead oversees it; when they are not also doing it, it shows apart and adds no load. Finished work
    // needs no overseeing.
    const lead =
      !finished && item.lead_id && result[item.lead_id] && !people.includes(item.lead_id) ? item.lead_id : null;
    // something planned only on a weekend still counts, on those days; otherwise weekends don't
    const weekendOnly = !!span && workingDaysBetween(span.start, span.end) === 0;
    const counts = (day: TDayCount) =>
      !!span && day.date >= span.start && day.date <= span.end && (day.working || weekendOnly);
    if (span && lead) {
      if (runsToday) result[lead].today.leading += 1;
      for (const bucket of buckets) {
        const cell = result[lead].cells[bucket.key];
        if (span.start <= bucket.end && span.end >= bucket.start && cell.days.some(counts)) cell.ledIds.push(item.id);
      }
    }
    if (people.length === 0) continue;
    // finished without ever having a start or due date (often a batch closed in one go): there was no plan
    // to count it against, so it adds no load; the column it was closed in only notes it
    if (doneOn && !item.start_date && !item.target_date) {
      for (const bucket of buckets) {
        if (doneOn < bucket.start || doneOn > bucket.end) continue;
        for (const id of people) result[id].cells[bucket.key].closedUndatedIds.push(item.id);
      }
      continue;
    }
    if (!span) {
      for (const id of people) result[id].undatedIds.push(item.id);
      continue;
    }
    const lateToday = runsToday && daysLate(item.target_date, today) > 0;
    if (runsToday)
      for (const id of people) {
        result[id].today.doing += 1;
        if (lateToday) result[id].today.late += 1;
      }
    for (const bucket of buckets) {
      if (span.start > bucket.end || span.end < bucket.start) continue;
      for (const id of people) {
        const cell = result[id].cells[bucket.key];
        let counted = false;
        let late = false;
        for (const day of cell.days) {
          if (!counts(day)) continue;
          day.count += 1;
          counted = true;
          // an open item past its due date runs on to today (see itemSpan); those days count as late
          const lateBy = daysLate(item.target_date, day.date);
          if (lateBy) {
            day.late += 1;
            day.lateBy = Math.max(day.lateBy, lateBy);
            cell.lateBy = Math.max(cell.lateBy, lateBy);
            late = true;
          }
        }
        if (counted) cell.itemIds.push(item.id);
        if (late) cell.lateIds.push(item.id);
        if (late && finished) cell.doneLateIds.push(item.id);
        // finished on time: the column holding the day it was done shows it
        if (early !== null && doneOn && doneOn >= bucket.start && doneOn <= bucket.end) {
          cell.onTimeIds.push(item.id);
          cell.earlyBy = Math.max(cell.earlyBy, early);
        }
      }
    }
  }
  for (const memberId of memberIds) {
    const member = result[memberId];
    for (const bucket of buckets) {
      const cell = member.cells[bucket.key];
      cell.peak = cell.days.reduce((most, day) => Math.max(most, day.count), 0);
      member.peak = Math.max(member.peak, cell.peak);
    }
  }
  return result;
};

/** The bars under a week's number: Monday to Friday, each as tall as that day's count against the peak
 * (2 to 5 px, 0 for a free day). */
export const dayStrip = (cell: TCell): { date: string; count: number; height: number }[] =>
  cell.days
    .filter((day) => day.working)
    .map((day) => ({
      date: day.date,
      count: day.count,
      height: day.count && cell.peak ? Math.round(1 + (4 * day.count) / cell.peak) : 0,
    }));

/** The day a task added from a column starts: that day in the day view, otherwise today when the column
 * holds it, else the column's first working day (weekends roll forward to Monday). */
export const defaultStartFor = (bucket: TBucket, today: string): string => {
  let day = bucket.start <= today && today <= bucket.end ? today : bucket.start;
  if (bucket.start === bucket.end) return day;
  while (!isWorkingDay(day) && day < bucket.end) day = addDays(day, 1);
  return day;
};

/** Heat level 0 (free) to 5 (6 or more things at once). */
export const loadLevel = (count: number): number => {
  if (count <= 0) return 0;
  if (count <= 1) return 1;
  if (count <= 2) return 2;
  if (count <= 3) return 3;
  if (count <= 5) return 4;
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

/** How late, 0 (on time) to 5, in working days past due: 1-2, 3-5, up to 2 weeks, up to 4 weeks, more. */
export const lateLevel = (workingDaysLate: number): number => {
  if (workingDaysLate <= 0) return 0;
  if (workingDaysLate <= 2) return 1;
  if (workingDaysLate <= 5) return 2;
  if (workingDaysLate <= 10) return 3;
  if (workingDaysLate <= 20) return 4;
  return 5;
};

export const LATE_LABELS = ["", "1–2d", "3–5d", "≤2w", "≤4w", "4w+"];

/** A cell holding overdue work turns red instead of blue, darker the longer it has been missed. One red
 * ramp per mode, checked with the palette validator (ordinal: one hue, monotone, every step clears the
 * surface); on a dark surface it runs the other way, like the blue one. */
export const LATE_COLORS = {
  light: ["transparent", "#f0958e", "#e86a61", "#d8443a", "#b52c23", "#821a14"],
  dark: ["transparent", "#93271f", "#bb3329", "#df4a3f", "#f07d75", "#f8b4ae"],
} as const;

/** Whether text on a red or green level's fill should be light (each pairing clears 4:1). */
export const lateTextIsLight = (level: number, dark: boolean): boolean => (dark ? level <= 2 : level >= 3);

/** How early, 1 (on the due date) to 5, in working days ahead of the due date: 0, 1-2, 3-5, up to 2 weeks,
 * more. 0 means nothing was finished on time. */
export const earlyLevel = (workingDaysEarly: number | null): number => {
  if (workingDaysEarly === null || workingDaysEarly < 0) return 0;
  if (workingDaysEarly === 0) return 1;
  if (workingDaysEarly <= 2) return 2;
  if (workingDaysEarly <= 5) return 3;
  if (workingDaysEarly <= 10) return 4;
  return 5;
};

export const EARLY_LABELS = ["", "on the day", "1–2d", "3–5d", "≤2w", "2w+"];

/** A column where someone finished work on or before its due date turns green, darker the earlier it was
 * done (red still wins when something in it is late). One green ramp per mode, checked with the palette
 * validator like the red one. Green cells also carry a check mark, so red and green differ without colour. */
export const EARLY_COLORS = {
  light: ["transparent", "#6cc283", "#3fa85c", "#2b8a46", "#1d6c35", "#0f4a22"],
  dark: ["transparent", "#1d6b36", "#28894a", "#38a95d", "#6cc988", "#a9e3b8"],
} as const;

const workingDays = (count: number) => (count === 1 ? "1 working day" : `${count} working days`);

/** "1 overdue · 1 done late · up to 7 working days late", or "" when nothing in the cell is late. */
export const explainLate = (cell: TCell): string => {
  if (!cell.lateIds.length) return "";
  const open = cell.lateIds.length - cell.doneLateIds.length;
  const parts = [open ? `${open} overdue` : "", cell.doneLateIds.length ? `${cell.doneLateIds.length} done late` : ""];
  return `${parts.filter(Boolean).join(" · ")} · up to ${workingDays(cell.lateBy)} late`;
};

/** "2 done on time · up to 3 working days early", or "" when nothing was finished on time in the cell. */
export const explainEarly = (cell: TCell): string => {
  if (!cell.onTimeIds.length) return "";
  const head = `${cell.onTimeIds.length} done on time`;
  return cell.earlyBy === 0 ? `${head} · on the due date` : `${head} · up to ${workingDays(cell.earlyBy)} early`;
};

/** The badge for work items a person leads but isn't doing: one violet, apart from the blue load ramp. */
export const LEAD_COLORS = {
  light: { background: "#eeedfe", color: "#3c3489", border: "#7f77dd" },
  dark: { background: "#26215c", color: "#cecbf6", border: "#534ab7" },
} as const;

export type TCellLook = {
  /** most work items at once */
  peak: number;
  /** work items led but not done */
  led: number;
  /** 1–5 on the red overdue scale, 0 when nothing is late */
  late: number;
  /** 1–5 on the green on-time scale, 0 when nothing was done on time (or red wins) */
  early: number;
  /** cell background, undefined for a free cell */
  fill?: string;
  /** text colour on that background */
  ink?: string;
};

/** How a cell looks: red for overdue work (darker the longer), else green for work done on time (darker the
 * earlier), else blue for how much is on. The desktop grid and the phone cards share it. */
export const cellLook = (cell: TCell | undefined, dark: boolean): TCellLook => {
  const peak = cell?.peak ?? 0;
  const led = cell?.ledIds.length ?? 0;
  const level = loadLevel(peak);
  const late = lateLevel(cell?.lateBy ?? 0);
  const onTime = cell?.onTimeIds.length ?? 0;
  const early = late ? 0 : earlyLevel(onTime ? (cell?.earlyBy ?? 0) : null);
  const mode = dark ? "dark" : "light";
  const fill = late
    ? LATE_COLORS[mode][late]
    : early
      ? EARLY_COLORS[mode][early]
      : level
        ? LEVEL_COLORS[mode][level]
        : undefined;
  const lightText = late || early ? lateTextIsLight(late || early, dark) : levelTextIsLight(level, dark);
  const darkInk = late ? "#2b0b08" : early ? "#08240f" : "#10213a";
  return { peak, led, late, early, fill, ink: fill ? (lightText ? "#ffffff" : darkInk) : undefined };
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

const weekday = (iso: string) => toDate(iso).toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" });

/** How a cell's number came about, in words: "Up to 2 at once · Mon–Wed 2, Thu–Fri 1". */
export const explainCell = (unit: TWorkloadUnit, cell: TCell, bucket: TBucket): string => {
  const items = cell.itemIds.length;
  if (!items) return "Free";
  if (unit === "day") return `${items} work ${items === 1 ? "item" : "items"} in parallel`;
  const head = `Up to ${cell.peak} at once`;
  if (unit === "month") {
    const atPeak = cell.days.filter((day) => day.count === cell.peak).length;
    const busy = cell.days.filter((day) => day.working && day.count > 0).length;
    return `${head} (on ${atPeak} ${atPeak === 1 ? "day" : "days"}) · busy ${busy} of ${bucket.workingDays} working days`;
  }
  // a week: runs of days with the same count, weekends only when something is planned on them
  const runs: { from: string; to: string; count: number }[] = [];
  for (const day of cell.days) {
    if (!day.working && day.count === 0) continue;
    const last = runs[runs.length - 1];
    if (last && last.count === day.count && addDays(last.to, 1) === day.date) last.to = day.date;
    else runs.push({ from: day.date, to: day.date, count: day.count });
  }
  const parts = runs.map((run) => {
    const days = run.from === run.to ? weekday(run.from) : `${weekday(run.from)}–${weekday(run.to)}`;
    return `${days} ${run.count || "free"}`;
  });
  return `${head} · ${parts.join(", ")}`;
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
