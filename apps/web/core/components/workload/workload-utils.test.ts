/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import type { TWorkloadItem } from "./workload-utils";
import {
  addDays,
  addMonths,
  buildBuckets,
  cellLook,
  computeLoad,
  dayStrip,
  daysEarly,
  daysLate,
  defaultStartFor,
  earlyLevel,
  explainCell,
  explainEarly,
  explainLate,
  groupBuckets,
  itemSpan,
  LATE_COLORS,
  LEVEL_COLORS,
  EARLY_COLORS,
  lateLevel,
  loadLevel,
  mondayOf,
  shiftStart,
  viewStart,
  workingDaysBetween,
} from "./workload-utils";

const item = (id: string, start: string | null, due: string | null, assignees: string[]): TWorkloadItem => ({
  id,
  identifier: `P-${id}`,
  name: id,
  project_id: "p",
  start_date: start,
  target_date: due,
  priority: null,
  lead_id: null,
  state: { name: "Todo", group: "unstarted", color: "#999" },
  assignee_ids: assignees,
});

// Wednesday 2 December 2026
const TODAY = "2026-12-02";

describe("dates", () => {
  it("finds Mondays, months and working days", () => {
    expect(mondayOf(TODAY)).toBe("2026-11-30");
    expect(mondayOf("2026-12-06")).toBe("2026-11-30");
    expect(addMonths("2026-12-15", 2)).toBe("2027-02-01");
    expect(workingDaysBetween("2026-11-30", "2026-12-06")).toBe(5);
    expect(workingDaysBetween("2026-12-05", "2026-12-06")).toBe(0);
  });

  it("builds day, week and month columns", () => {
    expect(viewStart("day", TODAY)).toBe(TODAY);
    expect(viewStart("week", TODAY)).toBe("2026-11-02");
    expect(viewStart("month", TODAY)).toBe("2026-10-01");
    const weeks = buildBuckets("week", "2026-11-30", 2);
    expect(weeks.map((b) => [b.start, b.end, b.workingDays])).toEqual([
      ["2026-11-30", "2026-12-06", 5],
      ["2026-12-07", "2026-12-13", 5],
    ]);
    const months = buildBuckets("month", "2027-02-01", 1);
    expect([months[0].end, months[0].workingDays]).toEqual(["2027-02-28", 20]);
    expect(shiftStart("week", "2026-11-02", 1)).toBe("2027-05-03");
  });
});

describe("itemSpan", () => {
  it("uses start to due, a lone date as one day, and keeps overdue open work running to today", () => {
    expect(itemSpan({ start_date: "2026-12-03", target_date: "2026-12-08" }, TODAY)).toEqual({
      start: "2026-12-03",
      end: "2026-12-08",
    });
    expect(itemSpan({ start_date: null, target_date: "2026-12-09" }, TODAY)).toEqual({
      start: "2026-12-09",
      end: "2026-12-09",
    });
    expect(itemSpan({ start_date: "2026-11-20", target_date: "2026-11-25" }, TODAY)).toEqual({
      start: "2026-11-20",
      end: TODAY,
    });
    expect(itemSpan({ start_date: null, target_date: null }, TODAY)).toBeNull();
  });
});

describe("computeLoad", () => {
  const days = buildBuckets("day", "2026-11-30", 7);
  const weeks = buildBuckets("week", "2026-11-30", 2);

  it("counts work items in parallel per person and day", () => {
    const load = computeLoad(
      [
        item("a", "2026-11-30", "2026-12-04", ["ann"]),
        item("b", "2026-12-02", "2026-12-03", ["ann", "bob"]),
        item("c", null, null, ["bob"]),
        item("d", "2026-12-01", "2026-12-01", ["someone-else"]),
      ],
      ["ann", "bob"],
      days,
      TODAY
    );
    expect(days.map((b) => load.ann.cells[b.key].peak)).toEqual([1, 1, 2, 2, 1, 0, 0]);
    expect(load.ann.cells["2026-12-02"].itemIds).toEqual(["a", "b"]);
    expect(load.bob.undatedIds).toEqual(["c"]);
    expect(load.bob.cells["2026-12-03"].peak).toBe(1);
    expect(load.ann.today).toEqual({ doing: 2, leading: 0, late: 0 });
    expect(load.bob.today).toEqual({ doing: 1, leading: 0, late: 0 });
  });

  it("shows the most at once in a week, with each day's count", () => {
    const load = computeLoad(
      [item("a", "2026-11-30", "2026-12-04", ["ann"]), item("b", "2026-12-02", "2026-12-03", ["ann"])],
      ["ann"],
      weeks,
      TODAY
    );
    const week = load.ann.cells["2026-11-30"];
    expect(week.peak).toBe(2);
    expect(week.days.map((day) => day.count)).toEqual([1, 1, 2, 2, 1, 0, 0]);
    expect(dayStrip(week).map((day) => day.height)).toEqual([3, 3, 5, 5, 3]);
    expect(load.ann.cells["2026-12-07"].peak).toBe(0);
    expect(load.ann.peak).toBe(2);
  });

  it("counts weekend-only work on its days, but not the weekend inside longer work", () => {
    const load = computeLoad(
      [item("w", "2026-12-05", "2026-12-05", ["ann"]), item("x", "2026-12-04", "2026-12-07", ["ann"])],
      ["ann"],
      days,
      TODAY
    );
    expect(load.ann.cells["2026-12-05"].itemIds).toEqual(["w"]);
    expect(load.ann.cells["2026-12-05"].peak).toBe(1);
    expect(load.ann.cells["2026-12-06"].peak).toBe(0);
  });

  it("counts what runs today even when the range shown is elsewhere", () => {
    const [later] = buildBuckets("week", "2027-01-04", 1);
    const led = { ...item("l", "2026-12-01", "2026-12-03", []), lead_id: "ann" };
    const load = computeLoad([item("a", "2026-12-01", "2026-12-03", ["ann"]), led], ["ann"], [later], TODAY);
    expect(load.ann.today).toEqual({ doing: 1, leading: 1, late: 0 });
    expect(load.ann.peak).toBe(0);
  });
});

describe("overdue work", () => {
  it("counts working days without walking day by day", () => {
    const slow = (start: string, end: string) => {
      let count = 0;
      for (let day = start; day <= end; day = addDays(day, 1))
        if (![0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay())) count += 1;
      return count;
    };
    for (const [start, end] of [
      ["2026-11-30", "2026-11-30"],
      ["2026-12-05", "2026-12-06"],
      ["2026-12-04", "2026-12-07"],
      ["2026-10-14", "2026-12-02"],
      ["2025-12-31", "2027-03-01"],
    ])
      expect(workingDaysBetween(start, end)).toBe(slow(start, end));
  });

  it("measures how late an item is in working days", () => {
    expect(daysLate(null, TODAY)).toBe(0);
    expect(daysLate("2026-12-02", TODAY)).toBe(0); // due today is not late
    expect(daysLate("2026-12-01", TODAY)).toBe(1);
    expect(daysLate("2026-11-27", TODAY)).toBe(3); // due Friday: Mon, Tue, Wed
    expect(daysLate("2026-12-04", "2026-12-05")).toBe(1); // the Saturday after a Friday is already late
    expect([0, 1, 2, 3, 5, 6, 10, 11, 20, 21].map(lateLevel)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4, 5]);
  });

  it("marks late days and gets darker column by column as the miss goes on", () => {
    const weeks = buildBuckets("week", "2026-11-09", 4);
    // due Wed 11 Nov and still open on Wed 2 Dec, next to an item that is on time
    const load = computeLoad(
      [item("late", "2026-11-09", "2026-11-11", ["ann"]), item("ok", "2026-11-30", "2026-12-04", ["ann"])],
      ["ann"],
      weeks,
      TODAY
    );
    const cells = weeks.map((b) => load.ann.cells[b.key]);
    expect(cells.map((c) => c.lateBy)).toEqual([2, 7, 12, 15]);
    expect(cells.map((c) => lateLevel(c.lateBy))).toEqual([1, 3, 4, 4]);
    expect(cells.map((c) => c.lateIds)).toEqual([["late"], ["late"], ["late"], ["late"]]);
    // first week: Mon-Wed on time, Thu-Fri late
    expect(cells[0].days.slice(0, 5).map((d) => d.late)).toEqual([0, 0, 0, 1, 1]);
    expect(cells[3].itemIds).toEqual(["late", "ok"]);
    expect(cells[3].days.slice(0, 3).map((d) => d.late)).toEqual([1, 1, 1]);
    expect(load.ann.today).toEqual({ doing: 2, leading: 0, late: 1 });
    expect(explainLate(cells[3])).toBe("1 overdue · up to 15 working days late");
  });

  it("leaves work on time and work without a due date alone", () => {
    const load = computeLoad(
      [item("ok", "2026-11-30", "2026-12-04", ["ann"]), item("start-only", "2026-11-23", null, ["ann"])],
      ["ann"],
      buildBuckets("week", "2026-11-23", 2),
      TODAY
    );
    expect(load.ann.cells["2026-11-23"].lateIds).toEqual([]);
    expect(load.ann.cells["2026-11-30"].lateBy).toBe(0);
    expect(explainLate(load.ann.cells["2026-11-30"])).toBe("");
  });
});

describe("finished work", () => {
  const done = (id: string, start: string | null, due: string | null, on: string, who = ["ann"]) => ({
    ...item(id, start, due, who),
    completed_on: on,
  });

  it("runs from its start to the day it was done, not to today", () => {
    expect(itemSpan(done("a", "2026-11-02", "2026-11-13", "2026-11-10"), TODAY)).toEqual({
      start: "2026-11-02",
      end: "2026-11-10",
    });
    // done before it was meant to start: just that day
    expect(itemSpan(done("b", "2026-11-20", "2026-11-27", "2026-11-18"), TODAY)).toEqual({
      start: "2026-11-18",
      end: "2026-11-18",
    });
    expect(itemSpan(done("c", null, null, "2026-11-18"), TODAY)).toEqual({ start: "2026-11-18", end: "2026-11-18" });
  });

  it("measures how early, and grades it", () => {
    expect(daysEarly(done("a", null, "2026-11-13", "2026-11-13"))).toBe(0);
    expect(daysEarly(done("a", null, "2026-11-13", "2026-11-10"))).toBe(3); // Tue: Wed, Thu, Fri
    expect(daysEarly(done("a", null, "2026-11-13", "2026-11-16"))).toBeNull(); // late
    expect(daysEarly(done("a", null, null, "2026-11-16"))).toBeNull(); // no due date
    expect(daysEarly(item("open", null, "2026-11-13", ["ann"]))).toBeNull();
    expect([null, 0, 1, 2, 3, 5, 6, 10, 11].map(earlyLevel)).toEqual([0, 1, 2, 2, 3, 3, 4, 4, 5]);
  });

  it("turns the column it was done in green, the earlier the darker", () => {
    const weeks = buildBuckets("week", "2026-11-02", 3);
    const load = computeLoad(
      [
        done("early", "2026-11-02", "2026-11-20", "2026-11-04"), // 12 working days early
        done("on-day", "2026-11-09", "2026-11-13", "2026-11-13"),
      ],
      ["ann"],
      weeks,
      TODAY
    );
    const [first, second, third] = weeks.map((b) => load.ann.cells[b.key]);
    expect(first.onTimeIds).toEqual(["early"]);
    expect(first.earlyBy).toBe(12);
    expect(earlyLevel(first.earlyBy)).toBe(5);
    expect(second.onTimeIds).toEqual(["on-day"]);
    expect(earlyLevel(second.earlyBy)).toBe(1);
    expect(third.itemIds).toEqual([]); // the early one stopped when it was done
    expect(explainEarly(first)).toBe("1 done on time · up to 12 working days early");
    expect(explainEarly(second)).toBe("1 done on time · on the due date");
    expect(first.lateIds).toEqual([]);
  });

  it("stays red up to the day work finished late, darker the later", () => {
    const weeks = buildBuckets("week", "2026-11-09", 3);
    // due Wed 11 Nov, done Tue 24 Nov: 9 working days late
    const load = computeLoad([done("slow", "2026-11-09", "2026-11-11", "2026-11-24")], ["ann"], weeks, TODAY);
    const cells = weeks.map((b) => load.ann.cells[b.key]);
    expect(cells.map((c) => c.lateBy)).toEqual([2, 7, 9]);
    expect(cells.map((c) => c.doneLateIds)).toEqual([["slow"], ["slow"], ["slow"]]);
    expect(cells[2].onTimeIds).toEqual([]);
    expect(explainLate(cells[2])).toBe("1 done late · up to 9 working days late");
  });

  it("adds no load for work closed without ever having dates, but notes it", () => {
    const days = buildBuckets("day", "2026-11-09", 3);
    const load = computeLoad(
      [
        ...Array.from({ length: 5 }, (_, i) => done(`batch-${i}`, null, null, "2026-11-10")),
        done("planned", "2026-11-09", "2026-11-11", "2026-11-10"),
      ],
      ["ann"],
      days,
      TODAY
    );
    const cell = load.ann.cells["2026-11-10"];
    expect(cell.peak).toBe(1); // only the planned one
    expect(cell.itemIds).toEqual(["planned"]);
    expect(cell.closedUndatedIds).toHaveLength(5);
    expect(load.ann.undatedIds).toEqual([]); // "no dates" stays about open work
  });

  it("is history: not on anyone's plate today, and needs no lead", () => {
    const finishedToday = { ...done("t", "2026-12-01", "2026-12-04", TODAY), lead_id: "bob" };
    const load = computeLoad([finishedToday], ["ann", "bob"], buildBuckets("week", "2026-11-30", 1), TODAY);
    expect(load.ann.today).toEqual({ doing: 0, leading: 0, late: 0 });
    expect(load.bob.today).toEqual({ doing: 0, leading: 0, late: 0 });
    expect(load.bob.cells["2026-11-30"].ledIds).toEqual([]);
    expect(load.ann.cells["2026-11-30"].onTimeIds).toEqual(["t"]);
  });
});

describe("loadLevel", () => {
  it("bins counts into six levels", () => {
    expect([0, 1, 2, 3, 4, 5, 7].map(loadLevel)).toEqual([0, 1, 2, 3, 4, 4, 5]);
  });
});

describe("headers and explanations", () => {
  it("groups weeks under the month of their Thursday and days under their month", () => {
    const weeks = groupBuckets("week", buildBuckets("week", "2026-11-23", 3));
    expect(weeks.map((g) => [g.key, g.span])).toEqual([
      ["2026-11", 1],
      ["2026-12", 2],
    ]);
    const days = groupBuckets("day", buildBuckets("day", "2026-11-29", 4));
    expect(days.map((g) => [g.key, g.span])).toEqual([
      ["2026-11", 2],
      ["2026-12", 2],
    ]);
    expect(groupBuckets("month", buildBuckets("month", "2026-11-01", 3)).map((g) => g.label)).toEqual(["2026", "2027"]);
  });

  it("explains a week by its days", () => {
    const [week] = buildBuckets("week", "2026-12-07", 1);
    const cell = computeLoad(
      [item("a", "2026-12-07", "2026-12-09", ["p"]), item("b", "2026-12-08", "2026-12-09", ["p"])],
      ["p"],
      [week],
      "2026-12-01"
    ).p.cells[week.key];
    expect(cell.peak).toBe(2);
    expect(explainCell("week", cell, week)).toBe("Up to 2 at once · Mon 1, Tue–Wed 2, Thu–Fri free");
  });

  it("explains a month by its busiest days", () => {
    const [month] = buildBuckets("month", "2027-02-01", 1);
    const cell = computeLoad(
      [item("a", "2027-02-01", "2027-02-05", ["p"]), item("b", "2027-02-04", "2027-02-04", ["p"])],
      ["p"],
      [month],
      "2026-12-01"
    ).p.cells[month.key];
    expect(explainCell("month", cell, month)).toBe("Up to 2 at once (on 1 day) · busy 5 of 20 working days");
  });
});

describe("adding from a column", () => {
  it("starts on the day, today, or the first working day", () => {
    const [day] = buildBuckets("day", "2026-12-05", 1);
    expect(defaultStartFor(day, "2026-12-01")).toBe("2026-12-05");
    const [week] = buildBuckets("week", "2026-11-30", 1);
    expect(defaultStartFor(week, "2026-12-02")).toBe("2026-12-02");
    expect(defaultStartFor(week, "2026-12-05")).toBe("2026-12-06"); // Saturday rolls on, capped at the week end
    const [later] = buildBuckets("month", "2027-05-01", 1);
    expect(defaultStartFor(later, "2026-12-02")).toBe("2027-05-03");
  });

  it("keeps items a person only leads out of their load", () => {
    const [week] = buildBuckets("week", "2026-11-30", 1);
    const led = { ...item("l", "2026-11-30", "2026-12-04", []), lead_id: "p" };
    const both = { ...item("b", "2026-11-30", "2026-12-04", ["p"]), lead_id: "p" };
    const load = computeLoad([led, both], ["p"], [week], "2026-12-01").p;
    const cell = load.cells[week.key];
    expect(load.today).toEqual({ doing: 1, leading: 1, late: 0 });
    expect(cell.peak).toBe(1);
    expect(cell.itemIds).toEqual(["b"]);
    expect(cell.ledIds).toEqual(["l"]);
  });

  it("shows leading on the same days as doing, so not on the weekend inside longer work", () => {
    const days = buildBuckets("day", "2026-12-04", 4);
    const led = { ...item("l", "2026-12-04", "2026-12-07", []), lead_id: "p" };
    const load = computeLoad([led], ["p"], days, "2026-12-01").p;
    expect(days.map((day) => load.cells[day.key].ledIds.length)).toEqual([1, 0, 0, 1]);
  });
});

describe("cellLook", () => {
  const days = buildBuckets("day", "2026-11-30", 7);

  it("is blank when free, blue for load, red when late wins over green", () => {
    const due = { ...item("late", "2026-11-23", "2026-11-25", ["ann"]) };
    const early = { ...item("early", "2026-11-30", "2026-12-04", ["ann"]), completed_on: "2026-12-01" };
    const load = computeLoad([item("a", "2026-12-03", "2026-12-03", ["ann"]), due, early], ["ann"], days, TODAY);
    expect(cellLook(load.ann.cells["2026-12-05"], false)).toMatchObject({ peak: 0, fill: undefined, ink: undefined });
    expect(cellLook(load.ann.cells["2026-12-03"], false)).toMatchObject({
      peak: 1,
      late: 0,
      early: 0,
      fill: LEVEL_COLORS.light[1],
    });
    // the early finish on 1 Dec is green; on 2 Dec the overdue item turns it red
    expect(cellLook(load.ann.cells["2026-12-01"], false)).toMatchObject({
      late: lateLevel(load.ann.cells["2026-12-01"].lateBy),
    });
    const finished = cellLook(load.ann.cells["2026-12-01"], true);
    expect(finished.fill).toBe(finished.late ? LATE_COLORS.dark[finished.late] : EARLY_COLORS.dark[finished.early]);
    expect(cellLook(undefined, false)).toMatchObject({ peak: 0, led: 0, fill: undefined });
  });
});
