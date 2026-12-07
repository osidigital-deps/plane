/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import type { TUEntry, TUPerson, TUProject, TUSettings } from "@/services/utilisation.service";
import {
  availableHours,
  defaultForecast,
  fmtHours,
  fmtPct,
  fyLabel,
  fyMonths,
  fyOf,
  monthCell,
  personYear,
  shadeStep,
  teamByMonth,
} from "./utilisation-utils";

const SETTINGS: TUSettings = { annual_hours: 2080, fy_start_month: 4, monthly_cap_hours: 168 };
const MONTHS = fyMonths(2026, 4);

const person = (start: string, extra: Partial<TUPerson> = {}): TUPerson => ({
  id: "p1",
  member_id: "m1",
  start_date: start,
  end_date: null,
  target_pct: 70,
  ...extra,
});

const PROJECTS: Record<string, TUProject> = {
  acme: { id: "acme", name: "Acme", kind: "delivery", billable: true, entry_count: 0 },
  bid: { id: "bid", name: "Bid", kind: "presales", billable: false, entry_count: 0 },
  ops: { id: "ops", name: "Ops", kind: "internal", billable: true, entry_count: 0 },
};

const entry = (project: string, month: string, hours: number, is_forecast = false): TUEntry => ({
  person_id: "p1",
  project_id: project,
  month,
  hours: hours.toFixed(2),
  is_forecast,
});

/** Mon–Fri days of a month from `from` (inclusive), counted independently of the code under test. */
function weekdays(year: number, monthIndex: number, from = 1): number {
  let n = 0;
  for (let d = from; d <= new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate(); d++) {
    const dow = new Date(Date.UTC(year, monthIndex, d)).getUTCDay();
    if (dow !== 0 && dow !== 6) n++;
  }
  return n;
}

describe("financial year", () => {
  it("full year", () => {
    expect(MONTHS[0]).toBe("2026-04-01");
    expect(MONTHS[11]).toBe("2027-03-01");
    const total = MONTHS.reduce((sum, m) => sum + availableHours(person("2026-04-01"), m, 2080), 0);
    expect(total).toBeCloseTo(2080, 2);
  });

  it("january start", () => {
    const months = fyMonths(2026, 1);
    expect(months[0]).toBe("2026-01-01");
    expect(months[11]).toBe("2026-12-01");
    expect(fyOf(new Date("2026-03-10T12:00:00Z"), 4)).toBe(2025);
    expect(fyOf(new Date("2026-04-01T12:00:00Z"), 4)).toBe(2026);
    expect(fyLabel(2026, 4)).toBe("FY 2026-27");
    expect(fyLabel(2026, 1)).toBe("FY 2026");
  });

  it("joins mid-month", () => {
    const p = person("2026-10-13");
    const expected = (2080 / 12) * (weekdays(2026, 9, 13) / weekdays(2026, 9));
    expect(availableHours(p, "2026-10-01", 2080)).toBeCloseTo(expected, 6);
    expect(availableHours(p, "2026-09-01", 2080)).toBe(0);
    expect(monthCell(p, "2026-09-01", [], PROJECTS, SETTINGS).outside).toBe(true);
    expect(monthCell(p, "2026-10-01", [], PROJECTS, SETTINGS).outside).toBe(false);
  });

  it("leaves mid-month", () => {
    const p = person("2026-04-01", { end_date: "2026-06-10" });
    const expected = ((2080 / 12) * (weekdays(2026, 5) - weekdays(2026, 5, 11))) / weekdays(2026, 5);
    expect(availableHours(p, "2026-06-01", 2080)).toBeCloseTo(expected, 6);
    expect(availableHours(p, "2026-07-01", 2080)).toBe(0);
  });

  it("outside the year", () => {
    const year = personYear(person("2027-05-01"), MONTHS, [], PROJECTS, SETTINGS, new Date("2026-10-15T12:00:00Z"));
    expect(year.available).toBe(0);
    expect(year.projectedPct).toBeNull();
    expect(year.toDatePct).toBeNull();
    expect(year.needed).toBe(0);
  });

  it("defaultForecast: this month and later are forecasts", () => {
    const today = new Date("2026-10-15T12:00:00Z");
    expect(defaultForecast("2026-09-01", today)).toBe(false);
    expect(defaultForecast("2026-10-01", today)).toBe(true);
    expect(defaultForecast("2027-01-01", today)).toBe(true);
  });
});

describe("billability", () => {
  const today = new Date("2026-10-15T12:00:00Z");
  const sixMonths = MONTHS.slice(0, 6).flatMap((m) => [entry("acme", m, 100), entry("bid", m, 50)]);

  it("pct and needed", () => {
    const year = personYear(person("2026-04-01"), MONTHS, sixMonths, PROJECTS, SETTINGS, today);
    expect(year.available).toBeCloseTo(2080, 2);
    expect(year.actualBillable).toBe(600); // presales left out
    expect(year.forecastBillable).toBe(0);
    expect(year.projectedPct).toBeCloseTo(600 / 2080, 6);
    expect(year.toDatePct).toBeCloseTo(600 / ((2080 / 12) * 6), 6); // Apr–Sep: the months before today's
    expect(year.needed).toBeCloseTo(0.7 * 2080 - 600, 6);
    expect(year.remainingMonths).toBe(6); // Oct–Mar
    expect(year.neededPerMonth).toBeCloseTo((0.7 * 2080 - 600) / 6, 6);
  });

  it("forecasts count toward projected, not to date", () => {
    const withForecast = [...sixMonths, entry("acme", "2026-11-01", 160, true)];
    const year = personYear(person("2026-04-01"), MONTHS, withForecast, PROJECTS, SETTINGS, today);
    expect(year.forecastBillable).toBe(160);
    expect(year.projectedPct).toBeCloseTo(760 / 2080, 6);
    expect(year.toDatePct).toBeCloseTo(600 / ((2080 / 12) * 6), 6);
  });

  it("over target", () => {
    const lots = MONTHS.map((m) => entry("acme", m, 2000 / 12));
    const year = personYear(person("2026-04-01"), MONTHS, lots, PROJECTS, SETTINGS, today);
    expect(year.needed).toBe(0);
    expect(year.neededPerMonth).toBe(0);
    expect(year.projectedPct ?? 0).toBeGreaterThan(0.9);
  });

  it("billable override", () => {
    const cell = monthCell(person("2026-04-01"), "2026-04-01", [entry("ops", "2026-04-01", 20)], PROJECTS, SETTINGS);
    expect(cell.billable).toBe(20);
    expect(cell.byKind.internal).toBe(20);
  });

  it("monthCell", () => {
    const p = person("2026-04-01", { target_pct: 70 });
    const cell = monthCell(p, "2026-04-01", sixMonths, PROJECTS, SETTINGS);
    expect(cell.total).toBe(150);
    expect(cell.billable).toBe(100);
    expect(cell.byKind).toEqual({ delivery: 100, presales: 50, internal: 0 });
    expect(cell.pct).toBeCloseTo(100 / (2080 / 12), 6);
    expect(cell.belowTarget).toBe(true);
    expect(cell.forecastOnly).toBe(false);
    const empty = monthCell(p, "2026-12-01", sixMonths, PROJECTS, SETTINGS);
    expect(empty.pct).toBe(0);
    expect(empty.forecastOnly).toBe(false);
  });

  it("forecastOnly", () => {
    const p = person("2026-04-01");
    const allForecast = [entry("acme", "2026-11-01", 80, true), entry("bid", "2026-11-01", 20, true)];
    expect(monthCell(p, "2026-11-01", allForecast, PROJECTS, SETTINGS).forecastOnly).toBe(true);
    const mixed = [entry("acme", "2026-11-01", 80, true), entry("bid", "2026-11-01", 20, false)];
    expect(monthCell(p, "2026-11-01", mixed, PROJECTS, SETTINGS).forecastOnly).toBe(false);
  });
});

describe("team and shading", () => {
  it("teamByMonth splits by kind and totals", () => {
    const entries = [
      entry("acme", "2026-04-01", 100),
      { ...entry("bid", "2026-04-01", 30), person_id: "p2" },
      entry("ops", "2026-05-01", 10),
    ];
    const team = teamByMonth(MONTHS, entries, PROJECTS);
    expect(team).toHaveLength(12);
    expect(team[0]).toEqual({ month: "2026-04-01", byKind: { delivery: 100, presales: 30, internal: 0 }, total: 130 });
    expect(team[1].byKind.internal).toBe(10);
    expect(team[2].total).toBe(0);
  });

  it("shade caps", () => {
    expect(shadeStep(1.4, 6)).toBe(5);
    expect(shadeStep(1, 6)).toBe(5);
    expect(shadeStep(0, 6)).toBe(0);
    expect(shadeStep(0.5, 6)).toBe(3);
    expect(shadeStep(null, 6)).toBe(-1);
  });
});

describe("formatting", () => {
  it("fmtHours rounds to one decimal and drops .0", () => {
    expect(fmtHours(173.3333)).toBe("173.3");
    expect(fmtHours(40)).toBe("40");
    expect(fmtHours(0)).toBe("0");
  });

  it("fmtPct shows a dash for none", () => {
    expect(fmtPct(null)).toBe("–");
    expect(fmtPct(0.694)).toBe("69%");
    expect(fmtPct(1.234)).toBe("123%");
  });
});

describe("hours outside employment", () => {
  it("are left out of the year", () => {
    const p = person("2026-04-01", { end_date: "2027-01-31" });
    const entries = [entry("acme", "2026-05-01", 40), entry("acme", "2027-02-01", 40, true)];
    const year = personYear(p, MONTHS, entries, PROJECTS, SETTINGS, new Date("2026-10-15T12:00:00Z"));
    expect(year.actualBillable).toBe(40);
    expect(year.forecastBillable).toBe(0);
  });
});

describe("monthly load against the cap", () => {
  const p = person("2026-04-01");
  const load = (hours: number[]) =>
    monthCell(
      p,
      "2026-04-01",
      hours.map((h, i) => ({ ...entry(i ? "bid" : "acme", "2026-04-01", h) })),
      PROJECTS,
      SETTINGS
    );

  it("counts every hour, billable or not", () => {
    expect(load([100, 60]).total).toBe(160);
    expect(load([100, 60]).load).toBe("full");
  });

  it("bands: under, full from 95% of the cap, over above it", () => {
    expect(load([159]).load).toBe("under");
    expect(load([159.6]).load).toBe("full");
    expect(load([168]).load).toBe("full");
    expect(load([168.5]).load).toBe("over");
    expect(load([0]).load).toBe("under");
  });

  it("prorates the cap in a joining month", () => {
    const joiner = person("2026-10-13");
    const cell = monthCell(joiner, "2026-10-01", [entry("acme", "2026-10-01", 120)], PROJECTS, SETTINGS);
    const cap = 168 * (cell.available / (2080 / 12));
    expect(cell.cap).toBeCloseTo(cap, 6);
    expect(cell.load).toBe(120 > cap ? "over" : 120 >= 0.95 * cap ? "full" : "under");
  });

  it("is none outside employment", () => {
    expect(monthCell(person("2026-10-13"), "2026-09-01", [], PROJECTS, SETTINGS).load).toBe("none");
  });
});
