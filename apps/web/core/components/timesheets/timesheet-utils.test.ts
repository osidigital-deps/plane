/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import {
  addDays,
  formatDuration,
  formatHours,
  isWeekendIso,
  mondayOf,
  parseDuration,
  todayIso,
} from "./timesheet-utils";

describe("parseDuration", () => {
  it("reads the ways people type hours", () => {
    expect(parseDuration("1.5")).toBe(90);
    expect(parseDuration("1,5")).toBe(90);
    expect(parseDuration("1:30")).toBe(90);
    expect(parseDuration("2h")).toBe(120);
    expect(parseDuration("45m")).toBe(45);
    expect(parseDuration("1h 30m")).toBe(90);
    expect(parseDuration(" 8 ")).toBe(480);
    expect(parseDuration("")).toBe(0);
  });
  it("rejects nonsense, negatives and more than a day", () => {
    expect(parseDuration("abc")).toBeNull();
    expect(parseDuration("-1")).toBeNull();
    expect(parseDuration("25")).toBeNull();
    expect(parseDuration("1:75")).toBeNull();
  });
});

describe("formatting", () => {
  it("shows hours in cells and durations in labels", () => {
    expect(formatHours(90)).toBe("1.5");
    expect(formatHours(20)).toBe("0.33");
    expect(formatHours(0)).toBe("");
    expect(formatDuration(90)).toBe("1h 30m");
    expect(formatDuration(120)).toBe("2h");
    expect(formatDuration(5)).toBe("5m");
  });
});

describe("weeks", () => {
  it("finds the Monday and moves by days", () => {
    expect(mondayOf("2026-12-04")).toBe("2026-11-30"); // Friday
    expect(mondayOf("2026-12-06")).toBe("2026-11-30"); // Sunday
    expect(mondayOf("2026-11-30")).toBe("2026-11-30");
    expect(addDays("2026-11-30", 7)).toBe("2026-12-07");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(isWeekendIso("2026-12-05")).toBe(true);
    expect(isWeekendIso("2026-12-04")).toBe(false);
    expect(todayIso(new Date(2026, 11, 4, 23, 30))).toBe("2026-12-04");
  });
});
