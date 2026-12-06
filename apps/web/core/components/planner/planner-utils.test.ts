/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import type { TPlannerIssue, TPlannerStateInfo } from "./planner-utils";
import {
  applyAssignees,
  assigneeRank,
  bandColor,
  barStatus,
  buildRows,
  clampColumnWidth,
  clampSheetWidth,
  dueNote,
  MIN_SHEET_WIDTH,
  MIN_TIMELINE_WIDTH,
  epicRoots,
  idsBetween,
  fromDay,
  resolveColumnWidths,
  shiftDates,
  runInBatches,
  timelineRange,
  toDay,
  toggleMany,
  groupValues,
  matchesReviewerFilter,
  matchesPeople,
  meFirst,
  parentIdsOf,
  peopleOf,
  sortKeys,
  priorityTint,
  REVIEWING_ME,
  reviewerIdsOf,
  topGroupBands,
  workingDays,
} from "./planner-utils";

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

describe("column widths", () => {
  const columns = [
    { key: "name", width: 280 },
    { key: "lead", width: 120 },
  ];

  it("clamps dragged widths", () => {
    expect(clampColumnWidth(10)).toBe(48);
    expect(clampColumnWidth(5000)).toBe(640);
    expect(clampColumnWidth(201.6)).toBe(202);
  });

  it("uses saved widths and falls back to defaults", () => {
    expect(resolveColumnWidths(columns, undefined)).toEqual({ name: 280, lead: 120 });
    expect(resolveColumnWidths(columns, { name: 400, lead: Number.NaN })).toEqual({ name: 400, lead: 120 });
    expect(resolveColumnWidths(columns, { name: 9999 })).toEqual({ name: 640, lead: 120 });
  });
});

describe("epics (group by parent)", () => {
  const campaign = issue({ id: "epic", name: "Campaign agent", sequence_id: 10 });
  const copy = issue({
    id: "copy",
    parent_id: "epic",
    assignee_ids: ["ann"],
    start_date: "2026-12-01",
    target_date: "2026-12-05",
  });
  const ads = issue({
    id: "ads",
    parent_id: "epic",
    assignee_ids: ["bob"],
    start_date: "2026-12-03",
    target_date: "2026-12-12",
  });
  const step = issue({ id: "step", parent_id: "ads", assignee_ids: ["bob"], state_id: "done" });
  const loner = issue({ id: "loner" });
  const orphan = issue({ id: "orphan", parent_id: "elsewhere" });
  const all = [copy, ads, loner, step, campaign, orphan];

  it("maps every item in a tree to its top-level parent", () => {
    const roots = epicRoots(all);
    expect(Object.fromEntries(roots)).toEqual({ epic: "epic", copy: "epic", ads: "epic", step: "epic" });
  });

  it("groups the parent first, then its sub-items, with a rollup over all of them", () => {
    const rows = buildRows(all, {
      levels: ["parent"],
      states,
      collapsed: new Set(),
      today: TODAY,
      roots: epicRoots(all),
      orderOf: () => 0,
    });
    const header = rows[0];
    expect(header.kind === "group" && header.value).toBe("epic");
    expect(header.kind === "group" && header.rollup).toMatchObject({
      total: 4,
      done: 1,
      start: toDay("2026-12-01"),
      end: toDay("2026-12-12"),
    });
    expect(rows.slice(1, 5).map((row) => row.kind === "issue" && row.issue.id)).toEqual([
      "epic",
      "copy",
      "ads",
      "step",
    ]);
    // items with no tree here sit under "None", last
    expect(rows[5].kind === "group" && rows[5].value).toBe("None");
  });

  it("can nest people under each epic", () => {
    const rows = buildRows(all, {
      levels: ["parent", "assignee"],
      states,
      collapsed: new Set(),
      today: TODAY,
      roots: epicRoots(all),
    });
    const people = rows.filter((row) => row.kind === "group" && row.depth === 1 && row.key.includes("parent:epic"));
    expect(people.map((row) => row.kind === "group" && row.value)).toEqual(["ann", "bob", "None"]);
  });

  it("groups by module, an item in two modules under both", () => {
    const rows = buildRows([issue({ id: "a", module_ids: ["m1", "m2"] }), issue({ id: "b" })], {
      levels: ["module"],
      states,
      collapsed: new Set(),
      today: TODAY,
    });
    expect(rows.filter((row) => row.kind === "group").map((row) => row.kind === "group" && row.value)).toEqual([
      "m1",
      "m2",
      "None",
    ]);
  });
});

describe("group colours", () => {
  it("gives every row the band of its top-level group", () => {
    const rows = buildRows([issue({ id: "a", lead_id: "x", assignee_ids: ["p"] }), issue({ id: "b", lead_id: "y" })], {
      levels: ["lead", "assignee"],
      states,
      collapsed: new Set(),
      today: TODAY,
    });
    expect(topGroupBands(rows)).toEqual([0, 0, 0, 1, 1, 1]);
    expect(bandColor(0)).not.toBe(bandColor(1));
    expect(bandColor(10)).toBe(bandColor(0));
    expect(bandColor(-1)).toBeNull();
  });

  it("has no bands when nothing is grouped", () => {
    const rows = buildRows([issue({ id: "a" })], { levels: [], states, collapsed: new Set(), today: TODAY });
    expect(topGroupBands(rows)).toEqual([-1]);
  });
});

describe("multi-select", () => {
  const rows = buildRows(
    [
      issue({ id: "a", lead_id: "x" }),
      issue({ id: "b", lead_id: "x" }),
      issue({ id: "c", lead_id: "y" }),
      issue({ id: "d", lead_id: "y" }),
    ],
    { levels: ["lead"], states, collapsed: new Set(["/lead:y"]), today: TODAY }
  );

  it("knows every item under a group, even a collapsed one", () => {
    const groups = rows.filter((row) => row.kind === "group");
    expect(groups.map((row) => row.kind === "group" && row.issueIds)).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("selects a range of shown rows either way", () => {
    expect(idsBetween(rows, "b", "a")).toEqual(["a", "b"]);
    expect(idsBetween(rows, "a", "a")).toEqual(["a"]);
    expect(idsBetween(rows, "gone", "b")).toEqual(["b"]);
  });

  it("toggles a group: on unless all are on", () => {
    const some = toggleMany(new Set(["a"]), ["a", "b"]);
    expect(some).toEqual(new Set(["a", "b"]));
    expect([...toggleMany(some, ["a", "b"])]).toEqual([]);
  });

  it("adds, replaces or removes assignees", () => {
    expect(applyAssignees(["p", "q"], ["q", "r"], "add")).toEqual(["p", "q", "r"]);
    expect(applyAssignees(["p", "q"], ["r"], "replace")).toEqual(["r"]);
    expect(applyAssignees(["p", "q"], ["q"], "remove")).toEqual(["p"]);
  });

  it("runs work in batches and reports what failed", async () => {
    let running = 0;
    let peak = 0;
    const failed = await runInBatches([1, 2, 3, 4, 5], 2, async (n) => {
      running += 1;
      peak = Math.max(peak, running);
      await Promise.resolve();
      running -= 1;
      if (n === 4) throw new Error("nope");
    });
    expect(failed).toEqual([4]);
    expect(peak).toBe(2);
  });
});

describe("clampSheetWidth", () => {
  it("shows at most every column and leaves some timeline", () => {
    expect(clampSheetWidth(900, 1100, 2000)).toBe(900);
    expect(clampSheetWidth(1500, 1100, 2000)).toBe(1100); // never wider than its columns
    expect(clampSheetWidth(1100, 1100, 1000)).toBe(1000 - MIN_TIMELINE_WIDTH); // some timeline stays
    expect(clampSheetWidth(50, 1100, 2000)).toBe(MIN_SHEET_WIDTH);
    expect(clampSheetWidth(50, 150, 2000)).toBe(150); // fewer columns than the minimum
    expect(clampSheetWidth(900, 1100, 0)).toBe(900); // area not measured yet
    expect(clampSheetWidth(250, 1100, 2000, 400)).toBe(400); // the pinned title column always shows whole
  });
});

describe("reviewer", () => {
  it("groups by reviewer, with no reviewer under None", () => {
    expect(groupValues(issue({ reviewer_id: "rae" }), "reviewer", states)).toEqual(["rae"]);
    expect(groupValues(issue({ reviewer_id: null }), "reviewer", states)).toEqual(["None"]);
    expect(groupValues(issue({}), "reviewer", states)).toEqual(["None"]);
    const rows = buildRows(
      [issue({ id: "a", reviewer_id: "rae" }), issue({ id: "b" }), issue({ id: "c", reviewer_id: "rae" })],
      { levels: ["reviewer"], states, collapsed: new Set(), today: TODAY, orderOf: () => 0 }
    );
    const groups = rows.flatMap((row) => (row.kind === "group" ? [[row.value, row.rollup.total]] : []));
    expect(groups).toEqual([
      ["rae", 2],
      ["None", 1],
    ]);
  });

  it("filters on the signed-in user, someone else, or no one", () => {
    const mine = issue({ reviewer_id: "me-id" });
    const theirs = issue({ reviewer_id: "rae" });
    const nobody = issue({ reviewer_id: null });
    const keep = (filter: string | null, userId: string | null = "me-id") =>
      [mine, theirs, nobody].filter((item) => matchesReviewerFilter(item, filter, userId));
    expect(keep(null)).toEqual([mine, theirs, nobody]);
    expect(keep(REVIEWING_ME)).toEqual([mine]);
    expect(keep("rae")).toEqual([theirs]);
    // signed-in user not known yet: "Reviewing: me" shows nothing rather than everything
    expect(keep(REVIEWING_ME, null)).toEqual([]);
  });

  it("lists each reviewer once", () => {
    expect(
      reviewerIdsOf([
        issue({ reviewer_id: "rae" }),
        issue({ reviewer_id: null }),
        issue({ reviewer_id: "dee" }),
        issue({ reviewer_id: "rae" }),
      ])
    ).toEqual(["rae", "dee"]);
  });
});

describe("dueNote", () => {
  const day = (iso: string) => toDay(iso)!;
  it("says how late, how soon, or when it was done", () => {
    const late = issue({ start_date: "2026-11-20", target_date: "2026-12-01" });
    expect(dueNote(late, barStatus(late, states.todo, TODAY), TODAY)).toEqual({ kind: "late", days: 3 });
    const soon = issue({ target_date: "2026-12-04" });
    expect(dueNote(soon, "due_soon", TODAY)).toEqual({ kind: "due", days: 0 });
    const later = issue({ start_date: "2026-12-10" });
    expect(dueNote(later, "planned", TODAY)).toEqual({ kind: "starts", day: day("2026-12-10") });
    expect(dueNote(issue({}), "planned", TODAY)).toEqual({ kind: "undated" });
    expect(dueNote(issue({ target_date: "2026-11-01" }), "cancelled", TODAY)).toEqual({ kind: "cancelled" });
  });

  it("marks work finished after its due date as late", () => {
    const onTime = issue({ target_date: "2026-12-03", actual_end_date: "2026-12-02" });
    expect(dueNote(onTime, "done", TODAY)).toEqual({ kind: "done", day: day("2026-12-02"), late: false });
    const after = issue({ target_date: "2026-11-30", actual_end_date: "2026-12-02" });
    expect(dueNote(after, "done", TODAY)).toEqual({ kind: "done", day: day("2026-12-02"), late: true });
    expect(dueNote(issue({ target_date: "2026-11-30" }), "done", TODAY)).toEqual({
      kind: "done",
      day: null,
      late: false,
    });
  });
});

describe("people filter (avatars)", () => {
  const items = [
    { lead_id: "sri", assignee_ids: ["hm"] },
    { lead_id: "hm", assignee_ids: ["rr"] },
    { lead_id: "sri", assignee_ids: ["sri", "hm"] },
    { lead_id: null, assignee_ids: [] },
  ];

  it("lists leads and assignees once each, busiest first", () => {
    expect(peopleOf(items)).toEqual(["hm", "sri", "rr"]);
  });

  it("keeps everything with nobody picked", () => {
    expect(items.every((item) => matchesPeople(item, new Set()))).toBe(true);
  });

  it("keeps what any picked person leads or is assigned to", () => {
    expect(items.map((item) => matchesPeople(item, new Set(["rr"])))).toEqual([false, true, false, false]);
    expect(items.map((item) => matchesPeople(item, new Set(["rr", "sri"])))).toEqual([true, true, true, false]);
  });
});

describe("priority wash", () => {
  it("colours urgent and high rows only", () => {
    expect(priorityTint("urgent")).toContain("var(--priority-urgent)");
    expect(priorityTint("high")).toContain("var(--priority-high)");
    for (const priority of ["medium", "low", "none", null, undefined]) expect(priorityTint(priority)).toBeUndefined();
  });
});

describe("me first", () => {
  const rank = new Map([
    ["me", 0],
    ["amy", 1],
    ["bob", 2],
  ]);

  it("puts my own work first, then by assignee, unassigned last", () => {
    const items = [
      { id: "none", assignee_ids: [] },
      { id: "bob", assignee_ids: ["bob"] },
      { id: "mine", assignee_ids: ["bob", "me"] },
      { id: "amy", assignee_ids: ["amy"] },
    ];
    // oxlint-disable-next-line unicorn/no-array-sort -- sorting a fresh copy
    const ordered = [...items].sort((a, b) => assigneeRank(a, "me", rank) - assigneeRank(b, "me", rank));
    expect(ordered.map((item) => item.id)).toEqual(["mine", "amy", "bob", "none"]);
  });

  it("moves me to the front of a list of people", () => {
    expect(meFirst(["amy", "me", "bob"], "me")).toEqual(["me", "amy", "bob"]);
    expect(meFirst(["amy", "bob"], "me")).toEqual(["amy", "bob"]);
    expect(meFirst(["amy"], undefined)).toEqual(["amy"]);
  });

  it("orders the rows of a flat list the same way, keeping ties in place", () => {
    const issues = [
      issue({ id: "1", assignee_ids: ["bob"] }),
      issue({ id: "2", assignee_ids: [] }),
      issue({ id: "3", assignee_ids: ["me"] }),
      issue({ id: "4", assignee_ids: ["bob"] }),
    ];
    const rows = buildRows(issues, {
      levels: [],
      states: {},
      collapsed: new Set(),
      today: 0,
      issueRank: (item) => [assigneeRank(item, "me", rank)],
    });
    expect(rows.map((row) => (row.kind === "issue" ? row.issue.id : ""))).toEqual(["3", "1", "4", "2"]);
  });
});

describe("sort", () => {
  const rank = new Map([
    ["me", 0],
    ["amy", 1],
  ]);
  const items = [
    issue({ id: "low-mine", priority: "low", assignee_ids: ["me"], target_date: "2026-12-01" }),
    issue({ id: "urgent-amy", priority: "urgent", assignee_ids: ["amy"], target_date: null }),
    issue({ id: "none", priority: null, assignee_ids: [], target_date: "2026-11-20" }),
    issue({ id: "urgent-mine", priority: "urgent", assignee_ids: ["me"], target_date: "2026-12-09" }),
  ];
  const order = (sort: "mine" | "priority" | "due") =>
    buildRows(items, {
      levels: [],
      states: {},
      collapsed: new Set(),
      today: 0,
      issueRank: (item) => sortKeys(item, sort, "me", rank),
    }).map((row) => (row.kind === "issue" ? row.issue.id : ""));

  it("by priority, urgent first and your own first within a priority", () => {
    expect(order("priority")).toEqual(["urgent-mine", "urgent-amy", "low-mine", "none"]);
  });

  it("by due date, soonest first and undated last", () => {
    expect(order("due")).toEqual(["none", "low-mine", "urgent-mine", "urgent-amy"]);
  });

  it("mine first by default", () => {
    expect(order("mine")).toEqual(["low-mine", "urgent-mine", "urgent-amy", "none"]);
  });
});

describe("epics", () => {
  it("are the work items with sub-items here", () => {
    const issues = [
      { id: "epic", parent_id: null },
      { id: "task", parent_id: "epic" },
      { id: "sub", parent_id: "task" },
      { id: "loose", parent_id: "elsewhere" },
      { id: "plain", parent_id: null },
    ];
    expect(parentIdsOf(issues)).toEqual(new Set(["epic", "task"]));
  });
});
