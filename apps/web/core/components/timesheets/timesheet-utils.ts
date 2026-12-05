/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/** Pure helpers for timesheets: reading what people type as hours, and moving between weeks. */

const DAY_MS = 86_400_000;

/**
 * What someone typed in an hours cell, as minutes. Accepts "1.5", "1,5", "1:30", "2h", "45m", "1h 30m".
 * Empty means 0; anything unreadable, negative or over a day is null.
 */
export const parseDuration = (raw: string): number | null => {
  const text = raw.trim().toLowerCase().replace(",", ".");
  if (text === "") return 0;
  let minutes: number | null = null;
  const clock = /^(\d{1,2}):(\d{1,2})$/.exec(text);
  const units = /^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+)\s*m)?$/.exec(text);
  if (clock) {
    if (Number(clock[2]) >= 60) return null;
    minutes = Number(clock[1]) * 60 + Number(clock[2]);
  } else if (/^\d+(?:\.\d+)?$/.test(text)) minutes = Math.round(Number(text) * 60);
  else if (units && (units[1] || units[2])) minutes = Math.round(Number(units[1] ?? 0) * 60) + Number(units[2] ?? 0);
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0 || minutes > 24 * 60) return null;
  return minutes;
};

/** 90 -> "1.5", 0 -> "" (cells), with at most two decimals. */
export const formatHours = (minutes: number | null | undefined, empty = ""): string => {
  if (!minutes) return empty;
  return String(Math.round((minutes / 60) * 100) / 100);
};

/** 90 -> "1h 30m" (labels) */
export const formatDuration = (minutes: number | null | undefined): string => {
  const total = Math.max(0, Math.round(minutes ?? 0));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h && m) return `${h}h ${m}m`;
  if (h) return `${h}h`;
  return `${m}m`;
};

const toUtc = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Monday of the week of "YYYY-MM-DD". */
export const mondayOf = (iso: string): string => {
  const ms = toUtc(iso);
  const weekday = (new Date(ms).getUTCDay() + 6) % 7; // Monday = 0
  return fromUtc(ms - weekday * DAY_MS);
};

export const addDays = (iso: string, days: number): string => fromUtc(toUtc(iso) + days * DAY_MS);

/** Today in the viewer's own calendar, as "YYYY-MM-DD". */
export const todayIso = (now: Date = new Date()): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

/** "Mon 30 Nov" */
export const dayLabel = (iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

const shortDay = (iso: string, withYear: boolean) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(withYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });

/** "30 Nov – 6 Dec 2026" */
export const weekLabel = (monday: string): string =>
  `${shortDay(monday, false)} – ${shortDay(addDays(monday, 6), true)}`;

export const isWeekendIso = (iso: string): boolean => {
  const weekday = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return weekday === 0 || weekday === 6;
};

type TSummaryLike = {
  days: string[];
  rows: {
    key: string;
    osi_project: string;
    osi_task: string;
    minutes: number;
    days: Record<string, { minutes: number }>;
  }[];
};

/** The whole week as plain text, row by row, for pasting somewhere in one go. `noteOf` gives each day's note
 * (as edited on the page). */
export const summaryAsText = (summary: TSummaryLike, noteOf: (rowKey: string, day: string) => string): string =>
  summary.rows
    .map((row) =>
      [
        `${row.osi_project} / ${row.osi_task} (${formatHours(row.minutes, "0")}h)`,
        ...summary.days
          .filter((day) => row.days[day]?.minutes)
          .map((day) => `${dayLabel(day)} - ${formatHours(row.days[day].minutes)}h - ${noteOf(row.key, day)}`),
      ].join("\n")
    )
    .join("\n\n");
