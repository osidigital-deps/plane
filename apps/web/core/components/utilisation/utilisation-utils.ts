/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TUEntry, TUKind, TUPerson, TUProject, TUSettings } from "@/services/utilisation.service";

/**
 * Team utilisation maths. A full year is `annual_hours` (2080 by default), so a month is a twelfth of it;
 * the months someone joins or leaves count only the weekdays (Mon–Fri) they were employed. Dates are
 * "YYYY-MM-DD" strings and are never turned into local times.
 */

export const KINDS: TUKind[] = ["delivery", "presales", "internal"];

export type TByKind = Record<TUKind, number>;

/** How a month's total hours compare with the monthly cap: "full" from 95% of it, "over" above it. */
export type TLoad = "none" | "under" | "full" | "over";
export const FULL_FROM = 0.95;

export type TMonthCell = {
  available: number;
  billable: number;
  total: number;
  /** billable ÷ available; null when the person wasn't employed that month */
  pct: number | null;
  byKind: TByKind;
  /** every entry of the month is a forecast (false when there are none) */
  forecastOnly: boolean;
  belowTarget: boolean;
  outside: boolean;
  /** the month's cap (monthly_cap_hours, prorated like available hours) and where the total falls against it */
  cap: number;
  load: TLoad;
};

export type TPersonYear = {
  available: number;
  actualBillable: number;
  forecastBillable: number;
  /** actual billable ÷ available, over the months before this one */
  toDatePct: number | null;
  /** (actual + forecast billable) ÷ available, over the whole year */
  projectedPct: number | null;
  /** billable hours still to find to reach the target */
  needed: number;
  neededPerMonth: number;
  /** months from this one to the end of the year in which the person is employed */
  remainingMonths: number;
};

const pad = (n: number) => String(n).padStart(2, "0");
const parts = (day: string) => day.split("-").map(Number) as [number, number, number];
const emptyByKind = (): TByKind => ({ delivery: 0, presales: 0, internal: 0 });
const hoursOf = (entry: TUEntry) => Number(entry.hours) || 0;

/** The 1st of the month `today` is in, by the user's calendar. */
export const monthOf = (today: Date): string => `${today.getFullYear()}-${pad(today.getMonth() + 1)}-01`;

export function fyMonths(fy: number, startMonth: number): string[] {
  return Array.from({ length: 12 }, (_, i) => {
    const total = fy * 12 + (startMonth - 1) + i;
    return `${Math.floor(total / 12)}-${pad((total % 12) + 1)}-01`;
  });
}

export const fyOf = (day: Date, startMonth: number): number =>
  day.getMonth() + 1 >= startMonth ? day.getFullYear() : day.getFullYear() - 1;

export const fyLabel = (fy: number, startMonth: number): string =>
  startMonth === 1 ? `FY ${fy}` : `FY ${fy}-${pad((fy + 1) % 100)}`;

export const defaultForecast = (month: string, today: Date): boolean => month >= monthOf(today);

function weekdays(year: number, month: number, from: number, to: number): number {
  let count = 0;
  for (let day = from; day <= to; day++) {
    const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    if (dow !== 0 && dow !== 6) count++;
  }
  return count;
}

export function availableHours(person: TUPerson, month: string, annualHours: number): number {
  const [year, m] = parts(month);
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const monthEnd = `${year}-${pad(m)}-${pad(last)}`;
  if (person.start_date > monthEnd) return 0;
  if (person.end_date && person.end_date < month) return 0;
  const from = person.start_date >= month ? parts(person.start_date)[2] : 1;
  const to = person.end_date && person.end_date <= monthEnd ? parts(person.end_date)[2] : last;
  const all = weekdays(year, m, 1, last);
  return all ? (annualHours / 12) * (weekdays(year, m, from, to) / all) : 0;
}

export function monthCell(
  person: TUPerson,
  month: string,
  entries: TUEntry[],
  projectsById: Record<string, TUProject>,
  settings: TUSettings
): TMonthCell {
  const available = availableHours(person, month, settings.annual_hours);
  const byKind = emptyByKind();
  let billable = 0;
  let total = 0;
  let count = 0;
  let forecasts = 0;
  for (const entry of entries) {
    const project = projectsById[entry.project_id];
    if (entry.person_id !== person.id || entry.month !== month || !project) continue;
    const hours = hoursOf(entry);
    byKind[project.kind] += hours;
    total += hours;
    if (project.billable) billable += hours;
    count++;
    if (entry.is_forecast) forecasts++;
  }
  const outside = available === 0;
  const pct = outside ? null : billable / available;
  const cap = settings.monthly_cap_hours * (available / (settings.annual_hours / 12));
  const load: TLoad = outside ? "none" : total > cap + 1e-9 ? "over" : total >= FULL_FROM * cap ? "full" : "under";
  return {
    available,
    billable,
    total,
    pct,
    byKind,
    forecastOnly: count > 0 && forecasts === count,
    belowTarget: pct !== null && pct < person.target_pct / 100,
    outside,
    cap,
    load,
  };
}

export function personYear(
  person: TUPerson,
  months: string[],
  entries: TUEntry[],
  projectsById: Record<string, TUProject>,
  settings: TUSettings,
  today: Date
): TPersonYear {
  const current = monthOf(today);
  // months the person was employed in; hours left in any other month don't count
  const inYear = new Set<string>();
  let available = 0;
  let availableToDate = 0;
  let remainingMonths = 0;
  for (const month of months) {
    const hours = availableHours(person, month, settings.annual_hours);
    available += hours;
    if (hours > 0) inYear.add(month);
    if (month < current) availableToDate += hours;
    else if (hours > 0) remainingMonths++;
  }
  let actualBillable = 0;
  let forecastBillable = 0;
  let actualToDate = 0;
  for (const entry of entries) {
    const project = projectsById[entry.project_id];
    if (entry.person_id !== person.id || !inYear.has(entry.month) || !project?.billable) continue;
    const hours = hoursOf(entry);
    if (entry.is_forecast) forecastBillable += hours;
    else {
      actualBillable += hours;
      if (entry.month < current) actualToDate += hours;
    }
  }
  const booked = actualBillable + forecastBillable;
  const needed = available > 0 ? Math.max(0, (person.target_pct / 100) * available - booked) : 0;
  return {
    available,
    actualBillable,
    forecastBillable,
    toDatePct: availableToDate > 0 ? actualToDate / availableToDate : null,
    projectedPct: available > 0 ? booked / available : null,
    needed,
    neededPerMonth: needed > 0 ? needed / Math.max(1, remainingMonths) : 0,
    remainingMonths,
  };
}

export function teamByMonth(
  months: string[],
  entries: TUEntry[],
  projectsById: Record<string, TUProject>
): { month: string; byKind: TByKind; total: number }[] {
  const rows = new Map(months.map((month) => [month, { month, byKind: emptyByKind(), total: 0 }]));
  for (const entry of entries) {
    const row = rows.get(entry.month);
    const project = projectsById[entry.project_id];
    if (!row || !project) continue;
    const hours = hoursOf(entry);
    row.byKind[project.kind] += hours;
    row.total += hours;
  }
  return [...rows.values()];
}

/** Which step of a `steps`-long ramp a billability fraction falls on: -1 for none, capped at the darkest. */
export function shadeStep(pct: number | null, steps: number): number {
  if (pct === null) return -1;
  return Math.min(steps - 1, Math.floor(Math.max(0, pct) * steps));
}

/** Hours to one decimal, without a trailing ".0". */
export const fmtHours = (hours: number): string => String(Math.round(hours * 10) / 10);

/** A fraction as a whole percentage, or "–" when there is none. */
export const fmtPct = (pct: number | null): string => (pct === null ? "–" : `${Math.round(pct * 100)}%`);
