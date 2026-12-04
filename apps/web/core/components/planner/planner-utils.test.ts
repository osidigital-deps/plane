/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import type { TPlannerIssue, TPlannerStateInfo } from "./planner-utils";
import { barStatus, buildRows, fromDay, shiftDates, timelineRange, toDay, workingDays } from "./planner-utils";

const states: Record<string, TPlannerStateInfo> = {
  todo: { name: "Todo", group: "unstarted", color: "#999" },
  hold: { name: "On hold", group: "unstarted", color: "#8B5CF6" },
  doing: { name: "In Progress", group: "started", color: "#F59E0B" },
  done: { name: "Done", group: "completed", color: "#46A758" },
};

const issue = (overrides: Partial<TPlannerIssue>): TPlannerIssue => ({
  id: "x",
  name: "x",
  sequence_id: 1,
  state_id: "todo",
  priority: "none",
  type_id: null,
  lead_id: null,
  assignee_ids: [],
  start_date: null,
  target_date: null,
  completed_at: null,
  sort_order: 0,
  ...overrides,
});

const TODAY = toDay("2026-12-04")!;

describe("day helpers", () => {
  it("round-trips dates", () => {
    expect(fromDay(toDay("2026-02-28")!)).toBe("2026-02-28");
    expect(toDay("2026-12-05")! - toDay("2026-12-04")!).toBe(1);
    expect(toDay(null)).toBeNull();
    expect(toDay("nope")).toBeNull();
  });

  it("counts working days", () => {
    // Mon 30 Nov 2026 .. Sun 6 Dec 2026 -> 5 working days
    expect(workingDays(toDay("2026-11-30"), toDay("2026-12-06"))).toBe(5);
    expect(workingDays(null, TODAY)).toBeNull();
  });
});

describe("barStatus", () => {
  it("tells done, on hold, late, due soon and in progress apart", () => {
    expect(barStatus(issue({ state_id: "done", target_date: "2026-01-01" }), states.done, TODAY)).toBe("done");
    expect(barStatus(issue({ state_id: "hold", target_date: "2026-01-01" }), states.hold, TODAY)).toBe("on_hold");
    expect(barStatus(issue({ target_date: "2026-12-03" }), states.todo, TODAY)).toBe("late");
    expect(barStatus(issue({ target_date: "2026-12-05" }), states.todo, TODAY)).toBe("due_soon");
    expect(barStatus(issue({ target_date: "2026-12-05" }), states.doing, TODAY)).toBe("in_progress");
    expect(barStatus(issue({ target_date: "2026-12-30" }), states.todo, TODAY)).toBe("planned");
  });
});

describe("buildRows", () => {
  const issues = [
    issue({
      id: "a",
      lead_id: "lead1",
      assignee_ids: ["dev1"],
      state_id: "doing",
      start_date: "2026-12-01",
      target_date: "2026-12-03",
    }),
    issue({ id: "b", lead_id: "lead1", assignee_ids: ["dev1", "dev2"], state_id: "done", target_date: "2026-12-10" }),
    issue({ id: "c", lead_id: null, assignee_ids: [], state_id: "hold" }),
  ];

  it("nests lead then assignee, with rollups and multi-assignee issues under each person", () => {
    const rows = buildRows(issues, { levels: ["lead", "assignee"], states, collapsed: new Set(), today: TODAY });
    const shape = rows.map((row) =>
      row.kind === "group"
        ? `${"  ".repeat(row.depth)}${row.groupBy}:${row.value}`
        : `${"  ".repeat(row.depth)}${row.issue.id}`
    );
    expect(shape).toEqual([
      "lead:lead1",
      "  assignee:dev1",
      "    a",
      "    b",
      "  assignee:dev2",
      "    b",
      "lead:None",
      "  assignee:None",
      "    c",
    ]);
    const lead1 = rows[0];
    expect(lead1.kind === "group" && lead1.rollup).toMatchObject({
      total: 2,
      done: 1,
      late: 1,
      start: toDay("2026-12-01"),
      end: toDay("2026-12-10"),
    });
    const noLead = rows[6];
    expect(noLead.kind === "group" && noLead.rollup.onHold).toBe(1);
  });

  it("hides what is under a collapsed group", () => {
    const rows = buildRows(issues, {
      levels: ["lead", "assignee"],
      states,
      collapsed: new Set(["/lead:lead1"]),
      today: TODAY,
    });
    expect(rows.map((row) => row.key)).toEqual([
      "/lead:lead1",
      "/lead:None",
      "/lead:None/assignee:None",
      "/lead:None/assignee:None/i:c",
    ]);
  });

  it("orders group values and keeps None last", () => {
    const rows = buildRows(issues, {
      levels: ["state"],
      states,
      collapsed: new Set(),
      today: TODAY,
      orderOf: (_groupBy, value) => ["todo", "hold", "doing", "done"].indexOf(value),
    });
    expect(rows.filter((row) => row.kind === "group").map((row) => (row.kind === "group" ? row.value : ""))).toEqual([
      "hold",
      "doing",
      "done",
    ]);
  });

  it("with no levels lists issues flat", () => {
    const rows = buildRows(issues, { levels: [], states, collapsed: new Set(), today: TODAY });
    expect(rows.map((row) => row.kind)).toEqual(["issue", "issue", "issue"]);
  });
});

describe("timeline and dragging", () => {
  it("covers the work and today, with padding", () => {
    const [start, end] = timelineRange([issue({ start_date: "2026-12-10", target_date: "2026-12-20" })], TODAY, 7, 21);
    expect(start).toBe(TODAY - 7);
    expect(end).toBe(toDay("2026-12-20")! + 21);
  });

  it("moves and resizes without letting start pass end", () => {
    expect(shiftDates(10, 15, 3, "move")).toEqual([13, 18]);
    expect(shiftDates(10, 15, 9, "start")).toEqual([15, 15]);
    expect(shiftDates(10, 15, -9, "end")).toEqual([10, 10]);
    expect(shiftDates(null, 15, 2, "move")).toEqual([null, 17]);
    expect(shiftDates(10, 15, 0, "move")).toEqual([10, 15]);
  });
});
