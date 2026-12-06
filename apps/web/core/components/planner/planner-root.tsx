/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { ChevronDown, ChevronRight, Crown, Layers, Search, Timer, UserCheck, X } from "lucide-react";
import { PriorityIcon } from "@plane/propel/icons";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import type { TIssue, TIssuePriorities } from "@plane/types";
import { Avatar } from "@plane/ui";
import { getFileURL } from "@plane/utils";
// components
import { DateDropdown } from "@/components/dropdowns/date";
import { MemberDropdown } from "@/components/dropdowns/member/dropdown";
import { StateDropdown } from "@/components/dropdowns/state/dropdown";
import { IssueTypeIcon } from "@/components/issues/issue-type-icon";
import { LogTimeModal } from "@/components/timesheets/issue-time-log";
// hooks
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useMember } from "@/hooks/store/use-member";
import { useModule } from "@/hooks/store/use-module";
import { useProject } from "@/hooks/store/use-project";
import { useProjectState } from "@/hooks/store/use-project-state";
import { useUser } from "@/hooks/store/user";
import { useNarrowScreen } from "@/hooks/use-narrow-screen";
import { useProjectIssueTypes } from "@/hooks/use-project-issue-types";
// services
import { IssueService } from "@/services/issue/issue.service";
import { nextActualEndDate } from "@/store/issue/actual-end-date";
import { COMPLETION_CANCELLED, completionPrompt, isCompleting } from "@/store/issue/completion-prompt.store";
// local
import { PlannerMobile } from "./planner-mobile";
import { PlannerPeopleFilter } from "./planner-people-filter";
import type {
  TPlannerSort,
  TAssigneeMode,
  TDragMode,
  TPlannerGroupKey,
  TPlannerGroupRow,
  TPlannerIssue,
  TPlannerStateInfo,
} from "./planner-utils";
import {
  BAR_STYLE,
  NONE_VALUE,
  PRESETS,
  REVIEWING_ME,
  applyAssignees,
  bandColor,
  barStatus,
  buildRows,
  clampColumnWidth,
  clampSheetWidth,
  epicRoots,
  fromDay,
  idsBetween,
  isWeekend,
  PRIORITY_ORDER,
  SORTS,
  sortKeys,
  matchesPeople,
  parentIdsOf,
  meFirst,
  priorityTint,
  matchesReviewerFilter,
  peopleOf,
  resolveColumnWidths,
  reviewerIdsOf,
  runInBatches,
  shiftDates,
  timelineRange,
  toDay,
  todayDay,
  toggleMany,
  topGroupBands,
  workingDays,
} from "./planner-utils";

const issueService = new IssueService();

const ROW_HEIGHT = 36;
const HEADER_HEIGHT = 52;
const ZOOMS = { day: 36, week: 16, month: 5 } as const;
type TZoom = keyof typeof ZOOMS;

const GROUP_OPTIONS: { key: TPlannerGroupKey; label: string }[] = [
  { key: "lead", label: "Lead" },
  { key: "reviewer", label: "Reviewer" },
  { key: "assignee", label: "Assignee" },
  { key: "state", label: "State" },
  { key: "state_group", label: "State group" },
  { key: "priority", label: "Priority" },
  { key: "type", label: "Type" },
  { key: "parent", label: "Parent" },
  { key: "module", label: "Epic" },
];

const STATE_GROUP_ORDER = ["backlog", "unstarted", "started", "completed", "cancelled"];

const COLUMNS = [
  { key: "name", label: "Work item", width: 280 },
  { key: "lead", label: "Lead", width: 120 },
  { key: "reviewer", label: "Reviewer", width: 120 },
  { key: "assignees", label: "Assignees", width: 104 },
  { key: "state", label: "State", width: 128 },
  { key: "start", label: "Start", width: 104 },
  { key: "due", label: "Due", width: 104 },
  { key: "actual", label: "Actual end", width: 104 },
  { key: "days", label: "Days", width: 52 },
] as const;
type TColumnKey = (typeof COLUMNS)[number]["key"];
// how much of the timeline stays in view when the sheet is dragged wider
/** Shifts the sheet's columns left by however far the sheet is scrolled sideways (set on the scroll area).
 * A margin, not a transform: a transform would trap the state dropdown's fixed-position list. The work item
 * column is sticky inside the sheet's clipped box, so it stays put while the others slide under it. */
const SHEET_SHIFT = "calc(var(--sheet-x, 0px) * -1)";

type TPrefs = {
  levels: TPlannerGroupKey[];
  zoom: TZoom;
  hideDone: boolean;
  /** priority icons on every row, and urgent and high rows washed in their colour */
  showPriority?: boolean;
  /** order of the work items under the last grouping */
  sort?: TPlannerSort;
  widths?: Record<string, number>;
  /** how much of the sheet shows, set by the divider; unset shows every column */
  sheetWidth?: number;
};
const DEFAULT_PREFS: TPrefs = { levels: ["lead", "assignee"], zoom: "week", hideDone: false };

const prefsKey = (projectId: string) => `plane-planner-prefs-${projectId}`;
const loadPrefs = (projectId: string): TPrefs => {
  try {
    const raw = window.localStorage.getItem(prefsKey(projectId));
    return raw ? { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<TPrefs>) } : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
};
const savePrefs = (projectId: string, prefs: TPrefs) => {
  try {
    window.localStorage.setItem(prefsKey(projectId), JSON.stringify(prefs));
  } catch {
    // storage may be unavailable (private window); the defaults still work
  }
};

/** All work items of the project, page by page. */
const fetchAllIssues = async (workspaceSlug: string, projectId: string): Promise<TPlannerIssue[]> => {
  const all: TPlannerIssue[] = [];
  let cursor = "1000:0:0";
  for (let page = 0; page < 20; page++) {
    // pages follow a cursor, so they have to be fetched one after another
    // oxlint-disable-next-line no-await-in-loop
    const response = await issueService.getIssuesFromServer(workspaceSlug, projectId, {
      per_page: 1000,
      cursor,
      order_by: "sort_order",
    });
    const results = response?.results;
    if (Array.isArray(results)) all.push(...(results as unknown as TPlannerIssue[]));
    if (!response?.next_page_results) break;
    cursor = response.next_cursor;
  }
  return all;
};

type TDrag = { issueId: string; mode: TDragMode; originX: number; delta: number };

type Props = { workspaceSlug: string; projectId: string };

export const PlannerRoot = observer(function PlannerRoot(props: Props) {
  const { workspaceSlug, projectId } = props;
  // store hooks
  const { getProjectById } = useProject();
  const { getProjectStates, fetchProjectStates } = useProjectState();
  const {
    getUserDetails,
    project: { fetchProjectMembers, getProjectMemberIds },
  } = useMember();
  const { peekIssue, setPeekIssue } = useIssueDetail();
  const { data: currentUser } = useUser();
  const { getModuleById, getProjectModuleIds, fetchModules } = useModule();
  const project = getProjectById(projectId);
  // a phone gets a card list over the same data and edits; the desktop sheet and timeline are unchanged
  const narrow = useNarrowScreen();
  const { issueTypes } = useProjectIssueTypes(workspaceSlug, projectId, !!project?.is_issue_type_enabled);
  // state
  const [prefs, setPrefs] = useState<TPrefs>(() => loadPrefs(projectId));
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [leadFilter, setLeadFilter] = useState<string | null>(null);
  // the avatar filter: people picked; work items any of them leads or is assigned to
  const [people, setPeople] = useState<Set<string>>(new Set());
  // REVIEWING_ME (the signed-in user), a person's id, or null for all reviewers
  const [reviewerFilter, setReviewerFilter] = useState<string | null>(null);
  const [drag, setDrag] = useState<TDrag | null>(null);
  // multi-select
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // the work item whose "Log time" dialog is open
  const [logTimeFor, setLogTimeFor] = useState<TPlannerIssue | null>(null);
  const lastClicked = useRef<string | null>(null);
  const [assigneeMode, setAssigneeMode] = useState<TAssigneeMode>("add");
  const [pickedAssignees, setPickedAssignees] = useState<string[]>([]);
  const [isBulkSaving, setIsBulkSaving] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const {
    data: issues,
    mutate,
    isLoading,
  } = useSWR(`PLANNER_ISSUES_${workspaceSlug}_${projectId}`, () => fetchAllIssues(workspaceSlug, projectId), {
    revalidateOnFocus: false,
  });

  useEffect(() => {
    if (!getProjectStates(projectId)) void fetchProjectStates(workspaceSlug, projectId);
    if (!getProjectMemberIds(projectId, false)) void fetchProjectMembers(workspaceSlug, projectId);
    if (prefs.levels.includes("module") && !getProjectModuleIds(projectId)) void fetchModules(workspaceSlug, projectId);
  }, [
    workspaceSlug,
    projectId,
    getProjectStates,
    fetchProjectStates,
    getProjectMemberIds,
    fetchProjectMembers,
    prefs.levels,
    getProjectModuleIds,
    fetchModules,
  ]);

  // refetch after the peek overview closes, since edits there go through the board's store
  const wasPeeking = useRef(false);
  useEffect(() => {
    if (peekIssue) wasPeeking.current = true;
    else if (wasPeeking.current) {
      wasPeeking.current = false;
      void mutate();
    }
  }, [peekIssue, mutate]);

  const updatePrefs = (next: Partial<TPrefs>) => {
    setPrefs((current) => {
      const merged = { ...current, ...next };
      savePrefs(projectId, merged);
      return merged;
    });
  };

  // column widths: dragged live, saved with the other planner settings when the drag ends
  const [liveWidths, setLiveWidths] = useState<Record<string, number> | null>(null);
  const widths = useMemo(
    () => liveWidths ?? resolveColumnWidths(COLUMNS, prefs.widths),
    [liveWidths, prefs.widths]
  ) as Record<TColumnKey, number>;
  const gridWidth = COLUMNS.reduce((sum, column) => sum + widths[column.key], 0);

  // the sheet is a window onto its columns: the divider sets how much shows, the rest scrolls sideways
  const [viewWidth, setViewWidth] = useState(0);
  const [liveSheet, setLiveSheet] = useState<number | null>(null);
  const sheetWidth = clampSheetWidth(liveSheet ?? prefs.sheetWidth ?? gridWidth, gridWidth, viewWidth, widths.name + 1);
  const sheetBarRef = useRef<HTMLDivElement>(null);
  /** copy the sheet's sideways scroll (kept by its scrollbar) onto the rows, without re-rendering them */
  const syncSheetScroll = useCallback(() => {
    scrollRef.current?.style.setProperty("--sheet-x", `${sheetBarRef.current?.scrollLeft ?? 0}px`);
  }, []);
  useEffect(() => {
    const area = scrollRef.current;
    if (!area) return;
    const resize = new ResizeObserver(([entry]) => setViewWidth(entry.contentRect.width));
    resize.observe(area);
    // sideways scrolling over the sheet moves the sheet; over the timeline, the timeline (natively)
    const onWheel = (event: WheelEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-sheet]")) return;
      const sideways = event.shiftKey ? event.deltaX || event.deltaY : event.deltaX;
      if (!sideways || (!event.shiftKey && Math.abs(event.deltaX) <= Math.abs(event.deltaY))) return;
      event.preventDefault();
      if (sheetBarRef.current) sheetBarRef.current.scrollLeft += sideways;
    };
    area.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      resize.disconnect();
      area.removeEventListener("wheel", onWheel);
    };
    // the scroll area mounts again when a phone turns into a wide screen
  }, [narrow]);
  // a narrower or wider sheet can change how far it may scroll
  useEffect(syncSheetScroll, [sheetWidth, gridWidth, syncSheetScroll]);

  /** Drag to change column widths; `next` turns the distance moved into new widths. */
  const startWidthDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    next: (base: Record<TColumnKey, number>, dx: number) => Record<string, number>
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const base = { ...widths };
    let latest: Record<string, number> = base;
    const onMove = (moveEvent: PointerEvent) => {
      latest = next(base, moveEvent.clientX - startX);
      setLiveWidths(latest);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setLiveWidths(null);
      updatePrefs({ widths: latest });
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const startColumnResize = (key: TColumnKey, event: ReactPointerEvent<HTMLDivElement>) =>
    startWidthDrag(event, (base, dx) => ({ ...base, [key]: clampColumnWidth(base[key] + dx) }));

  // the divider between the sheet and the timeline: shows more or less of the sheet; columns keep their
  // widths and the ones that don't fit are cut off on the right, a sideways scroll away
  const startSheetResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const base = sheetWidth;
    let latest = base;
    const onMove = (moveEvent: PointerEvent) => {
      latest = clampSheetWidth(base + moveEvent.clientX - startX, gridWidth, viewWidth, widths.name + 1);
      setLiveSheet(latest);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setLiveSheet(null);
      // dragged out to show every column: follow the columns from now on
      updatePrefs({ sheetWidth: latest >= gridWidth ? undefined : latest });
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const resetColumnWidth = (key: TColumnKey) => {
    const fallback = COLUMNS.find((column) => column.key === key)?.width;
    if (fallback) updatePrefs({ widths: { ...widths, [key]: fallback } });
  };

  const projectStates = getProjectStates(projectId);
  const states = useMemo(() => {
    const map: Record<string, TPlannerStateInfo & { sequence: number }> = {};
    for (const state of projectStates ?? []) {
      map[state.id] = { name: state.name, group: state.group, color: state.color, sequence: state.sequence };
    }
    return map;
  }, [projectStates]);

  const today = todayDay();
  const pxPerDay = ZOOMS[prefs.zoom];

  // epics (work items with sub-items) only show when grouping by parent, as the headers their tickets sit under
  const parentIds = useMemo(() => parentIdsOf(issues ?? []), [issues]);
  const groupsByParent = prefs.levels.includes("parent");
  const visibleIssues = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (issues ?? []).filter((issue) => {
      if (!groupsByParent && parentIds.has(issue.id)) return false;
      if (leadFilter && issue.lead_id !== leadFilter) return false;
      if (!matchesPeople(issue, people)) return false;
      if (!matchesReviewerFilter(issue, reviewerFilter, currentUser?.id)) return false;
      if (prefs.hideDone) {
        const group = issue.state_id ? states[issue.state_id]?.group : undefined;
        if (group === "completed" || group === "cancelled") return false;
      }
      if (needle && !`${project?.identifier}-${issue.sequence_id} ${issue.name}`.toLowerCase().includes(needle))
        return false;
      return true;
    });
  }, [
    issues,
    groupsByParent,
    parentIds,
    leadFilter,
    people,
    reviewerFilter,
    currentUser?.id,
    prefs.hideDone,
    search,
    states,
    project?.identifier,
  ]);

  const memberName = useCallback(
    (id: string) => (id === NONE_VALUE ? "" : (getUserDetails(id)?.display_name ?? "")),
    [getUserDetails]
  );

  // people sort alphabetically by display name, the signed-in person first
  const peopleRank = useMemo(() => {
    const ids = new Set<string>();
    for (const issue of issues ?? []) {
      if (issue.lead_id) ids.add(issue.lead_id);
      if (issue.reviewer_id) ids.add(issue.reviewer_id);
      for (const id of issue.assignee_ids ?? []) ids.add(id);
    }
    // oxlint-disable-next-line unicorn/no-array-sort -- sorting a fresh copy
    const alphabetical = [...ids].sort((a, b) => memberName(a).localeCompare(memberName(b)));
    const sorted = meFirst(alphabetical, currentUser?.id);
    return new Map(sorted.map((id, index) => [id, index]));
  }, [issues, memberName, currentUser?.id]);
  // under the last grouping (or flat): by priority or due date when picked, and your own work items first
  const sort = prefs.sort ?? "mine";
  const issueRank = useCallback(
    (issue: TPlannerIssue) => sortKeys(issue, sort, currentUser?.id, peopleRank),
    [sort, currentUser?.id, peopleRank]
  );

  // epics: every work item that has sub-items, keyed by id, and which epic each work item sits under
  const issuesById = useMemo(() => new Map((issues ?? []).map((issue) => [issue.id, issue])), [issues]);
  const roots = useMemo(() => epicRoots(issues ?? []), [issues]);

  const orderOf = useCallback(
    (groupBy: TPlannerGroupKey, value: string): number => {
      if (groupBy === "state") return states[value]?.sequence ?? 1e9;
      if (groupBy === "parent") return issuesById.get(value)?.sequence_id ?? 1e9;
      if (groupBy === "module") return getModuleById(value)?.sort_order ?? 1e9;
      if (groupBy === "state_group") return STATE_GROUP_ORDER.indexOf(value);
      if (groupBy === "priority") return PRIORITY_ORDER.indexOf(value);
      if (groupBy === "type") return issueTypes.findIndex((type) => type.id === value);
      return peopleRank.get(value) ?? 1e9;
    },
    [states, issueTypes, peopleRank, issuesById, getModuleById]
  );

  const rows = useMemo(
    () => buildRows(visibleIssues, { levels: prefs.levels, states, collapsed, today, orderOf, roots, issueRank }),
    [visibleIssues, prefs.levels, states, collapsed, today, orderOf, roots, issueRank]
  );
  // each top-level group (e.g. each lead) gets its own colour down the left edge
  const bands = useMemo(() => topGroupBands(rows), [rows]);

  // ---- multi-select: only work items still shown count ----
  const selectedIssues = useMemo(
    () => visibleIssues.filter((issue) => selected.has(issue.id)),
    [visibleIssues, selected]
  );
  const clearSelection = () => {
    setSelected(new Set());
    lastClicked.current = null;
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !completionPrompt.pending) setSelected(new Set());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onRowCheck = (issueId: string, shiftKey: boolean) => {
    if (shiftKey && lastClicked.current) {
      const range = idsBetween(rows, lastClicked.current, issueId);
      setSelected((current) => new Set([...current, ...range]));
    } else {
      setSelected((current) => toggleMany(current, [issueId]));
    }
    lastClicked.current = issueId;
  };

  const [rangeStart, rangeEnd] = useMemo(() => timelineRange(issues ?? [], today), [issues, today]);
  const totalDays = rangeEnd - rangeStart + 1;
  const timelineWidth = totalDays * pxPerDay;
  const xOf = (day: number) => (day - rangeStart) * pxPerDay;

  // start scrolled so that today sits near the left of the timeline
  const hasScrolled = useRef(false);
  useEffect(() => {
    if (hasScrolled.current || !issues || !scrollRef.current) return;
    hasScrolled.current = true;
    scrollRef.current.scrollLeft = Math.max(0, xOf(today) - 7 * pxPerDay);
  });

  const scrollToToday = () => {
    if (scrollRef.current) scrollRef.current.scrollLeft = Math.max(0, xOf(today) - 7 * pxPerDay);
  };

  const patchIssue = async (issueId: string, changes: Partial<TIssue>) => {
    let data = changes;
    const current = issues?.find((item) => item.id === issueId);
    // moving into a done state: ask for the actual end date first (closing the dialog cancels the move)
    if (current && data.state_id && !("actual_end_date" in data)) {
      const target = states[data.state_id];
      if (isCompleting(current.state_id ? states[current.state_id]?.group : undefined, target?.group)) {
        const answer = await completionPrompt.ask({
          issueName: current.name,
          stateName: target?.name ?? "Done",
          startDate: current.start_date,
          dueDate: current.target_date,
          current: current.actual_end_date ?? null,
        });
        if (answer === COMPLETION_CANCELLED) return;
        data = { ...data, actual_end_date: answer };
      }
    }
    // reopening a done item clears its actual end date on the server; show that straight away
    const local: Partial<TIssue> = { ...data };
    if (current && data.state_id && !("actual_end_date" in data)) {
      const next = nextActualEndDate(
        current.state_id ? states[current.state_id]?.group : undefined,
        states[data.state_id]?.group,
        current.actual_end_date ?? null
      );
      if (next !== undefined) local.actual_end_date = next;
    }
    const previous = issues;
    await mutate(
      (list) => list?.map((issue) => (issue.id === issueId ? ({ ...issue, ...local } as TPlannerIssue) : issue)),
      { revalidate: false }
    );
    try {
      await issueService.patchIssue(workspaceSlug, projectId, issueId, data);
    } catch (error) {
      await mutate(previous, { revalidate: false });
      const message = (error as { error?: string } | undefined)?.error;
      setToast({ type: TOAST_TYPE.ERROR, title: "Could not update the work item", message: message ?? undefined });
    }
  };

  // ---- bulk changes on the selected work items ----
  const bulkUpdate = async (label: string, changesFor: (issue: TPlannerIssue) => Partial<TIssue> | null) => {
    const plan = selectedIssues
      .map((issue) => ({ issue, changes: changesFor(issue) }))
      .filter((item): item is { issue: TPlannerIssue; changes: Partial<TIssue> } => !!item.changes);
    if (plan.length === 0) return;
    setIsBulkSaving(true);
    const byId = new Map(plan.map((item) => [item.issue.id, item.changes]));
    await mutate(
      (list) =>
        list?.map((issue) => (byId.has(issue.id) ? ({ ...issue, ...byId.get(issue.id) } as TPlannerIssue) : issue)),
      { revalidate: false }
    );
    const failed = await runInBatches(plan, 5, (item) =>
      issueService.patchIssue(workspaceSlug, projectId, item.issue.id, item.changes)
    );
    setIsBulkSaving(false);
    // reload: the server may have filled in or cleared related fields
    void mutate();
    const done = plan.length - failed.length;
    if (failed.length === 0)
      setToast({ type: TOAST_TYPE.SUCCESS, title: `${label} on ${done} work item${done === 1 ? "" : "s"}` });
    else
      setToast({
        type: TOAST_TYPE.ERROR,
        title: `${label}: ${failed.length} of ${plan.length} could not be updated`,
        message: failed.map((item) => `${project?.identifier}-${item.issue.sequence_id}`).join(", "),
      });
  };

  const bulkState = async (stateId: string) => {
    const target = states[stateId];
    const groupOf = (issue: TPlannerIssue) => (issue.state_id ? states[issue.state_id]?.group : undefined);
    const completing = selectedIssues.filter(
      (issue) => issue.state_id !== stateId && isCompleting(groupOf(issue), target?.group)
    );
    let endDate: string | null = null;
    if (completing.length > 0) {
      // one question for all of them; the date can't be before the latest start
      const latestStart = completing.reduce<string | null>(
        (latest, issue) => (issue.start_date && (!latest || issue.start_date > latest) ? issue.start_date : latest),
        null
      );
      const answer = await completionPrompt.ask({
        issueName: completing.length === 1 ? completing[0].name : `${completing.length} work items`,
        stateName: target?.name ?? "Done",
        startDate: latestStart,
        dueDate: completing.length === 1 ? completing[0].target_date : null,
        current: null,
      });
      if (answer === COMPLETION_CANCELLED) return;
      endDate = answer;
    }
    const completingIds = new Set(completing.map((issue) => issue.id));
    await bulkUpdate(`State set to ${target?.name ?? "new state"}`, (issue) => {
      if (issue.state_id === stateId) return null;
      return completingIds.has(issue.id) ? { state_id: stateId, actual_end_date: endDate } : { state_id: stateId };
    });
  };

  const applyPickedAssignees = () => {
    const picked = pickedAssignees;
    setPickedAssignees([]);
    if (picked.length === 0) return;
    const verb =
      assigneeMode === "add" ? "Assignees added" : assigneeMode === "remove" ? "Assignees removed" : "Assignees set";
    void bulkUpdate(verb, (issue) => {
      const current = issue.assignee_ids ?? [];
      const next = applyAssignees(current, picked, assigneeMode);
      const same = next.length === current.length && next.every((id) => current.includes(id));
      return same ? null : { assignee_ids: next };
    });
  };

  // ---- dragging bars ----
  const onBarPointerDown = (event: ReactPointerEvent, issueId: string, mode: TDragMode) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
    setDrag({ issueId, mode, originX: event.clientX, delta: 0 });
  };
  const onPointerMove = (event: ReactPointerEvent) => {
    if (!drag) return;
    const delta = Math.round((event.clientX - drag.originX) / pxPerDay);
    if (delta !== drag.delta) setDrag({ ...drag, delta });
  };
  const onPointerUp = () => {
    if (!drag) return;
    const issue = issues?.find((item) => item.id === drag.issueId);
    setDrag(null);
    if (!issue || drag.delta === 0) return;
    const [start, end] = shiftDates(toDay(issue.start_date), toDay(issue.target_date), drag.delta, drag.mode);
    void patchIssue(issue.id, {
      start_date: start === null ? null : fromDay(start),
      target_date: end === null ? null : fromDay(end),
    });
  };

  const datesFor = (issue: TPlannerIssue): [number | null, number | null] => {
    const start = toDay(issue.start_date);
    const end = toDay(issue.target_date);
    if (drag && drag.issueId === issue.id) return shiftDates(start, end, drag.delta, drag.mode);
    return [start, end];
  };

  const toggleGroup = (key: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const setLevel = (index: number, value: TPlannerGroupKey | "") => {
    const levels = prefs.levels.slice(0, index);
    if (value) levels.push(value);
    updatePrefs({ levels });
    setCollapsed(new Set());
  };

  const openIssue = (issue: TPlannerIssue) =>
    setPeekIssue({ workspaceSlug, projectId, issueId: issue.id, isArchived: false });

  // ---- rendering helpers ----
  const renderGroupLabel = (row: TPlannerGroupRow) => {
    const { groupBy, value } = row;
    if (groupBy === "lead" || groupBy === "reviewer" || groupBy === "assignee") {
      if (value === NONE_VALUE)
        return (
          <span className="text-tertiary">
            {groupBy === "lead" ? "No lead" : groupBy === "reviewer" ? "No reviewer" : "Unassigned"}
          </span>
        );
      const member = getUserDetails(value);
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <Avatar name={member?.display_name} src={getFileURL(member?.avatar_url ?? "")} size="sm" />
          <span className="truncate">{member?.display_name ?? "Former member"}</span>
          {groupBy === "lead" && <Crown className="text-amber-500 size-3 flex-shrink-0" />}
          {groupBy === "reviewer" && <UserCheck className="text-sky-500 size-3 flex-shrink-0" />}
        </span>
      );
    }
    if (groupBy === "state") {
      const state = states[value];
      return (
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full" style={{ backgroundColor: state?.color ?? "#999" }} />
          {state?.name ?? "No state"}
        </span>
      );
    }
    if (groupBy === "parent") {
      if (value === NONE_VALUE) return <span className="text-tertiary">No parent</span>;
      const epic = issuesById.get(value);
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <Layers className="size-3.5 flex-shrink-0 text-secondary" />
          <span className="text-tertiary">
            {project?.identifier}-{epic?.sequence_id}
          </span>
          <span className="truncate">{epic?.name ?? "Parent"}</span>
        </span>
      );
    }
    if (groupBy === "module") {
      if (value === NONE_VALUE) return <span className="text-tertiary">No epic</span>;
      return <span className="truncate">{getModuleById(value)?.name ?? "Epic"}</span>;
    }
    if (groupBy === "type") {
      const issueType = issueTypes.find((type) => type.id === value);
      return (
        <span className="flex items-center gap-1.5">
          {issueType && <IssueTypeIcon issueType={issueType} size={14} />}
          {issueType?.name ?? "No type"}
        </span>
      );
    }
    return <span className="capitalize">{value === NONE_VALUE ? "None" : value}</span>;
  };

  const monthMarks = useMemo(() => {
    const marks: { day: number; label: string }[] = [];
    for (let day = rangeStart; day <= rangeEnd; day++) {
      const iso = fromDay(day);
      if (day === rangeStart || iso.endsWith("-01")) {
        const date = new Date(`${iso}T00:00:00Z`);
        marks.push({
          day,
          label: date.toLocaleString(undefined, { month: "short", year: "numeric", timeZone: "UTC" }),
        });
      }
    }
    return marks;
  }, [rangeStart, rangeEnd]);

  const tickDays = useMemo(() => {
    const ticks: number[] = [];
    for (let day = rangeStart; day <= rangeEnd; day++) {
      const weekday = new Date(day * 86_400_000).getUTCDay();
      if (prefs.zoom === "day" || (prefs.zoom === "week" && weekday === 1)) ticks.push(day);
    }
    return ticks;
  }, [rangeStart, rangeEnd, prefs.zoom]);

  const totals = useMemo(() => {
    let late = 0;
    let onHold = 0;
    for (const issue of visibleIssues) {
      const status = barStatus(issue, issue.state_id ? states[issue.state_id] : undefined, today);
      if (status === "late") late++;
      if (status === "on_hold") onHold++;
    }
    return { count: visibleIssues.length, late, onHold };
  }, [visibleIssues, states, today]);

  const leadIds = useMemo(
    () => [...new Set((issues ?? []).map((issue) => issue.lead_id).filter(Boolean) as string[])],
    [issues]
  );

  const reviewerIds = useMemo(() => reviewerIdsOf(issues ?? []), [issues]);
  const personIds = useMemo(() => meFirst(peopleOf(issues ?? []), currentUser?.id), [issues, currentUser?.id]);

  const selectClass =
    "h-7 rounded-md border border-subtle bg-layer-1 px-2 text-caption-md-regular text-primary outline-none";

  if (narrow)
    return (
      <>
        <PlannerMobile
          projectId={projectId}
          projectIdentifier={project?.identifier}
          rows={rows}
          bands={bands}
          states={states}
          today={today}
          isLoading={isLoading}
          hasIssues={!!issues}
          totals={totals}
          search={search}
          onSearch={setSearch}
          levels={prefs.levels}
          onLevels={(levels) => {
            updatePrefs({ levels });
            setCollapsed(new Set());
          }}
          leadFilter={leadFilter}
          onLeadFilter={setLeadFilter}
          personIds={personIds}
          people={people}
          onPeople={setPeople}
          leadIds={leadIds}
          reviewerFilter={reviewerFilter}
          onReviewerFilter={setReviewerFilter}
          reviewerIds={reviewerIds}
          memberName={memberName}
          hideDone={prefs.hideDone}
          onHideDone={(hideDone) => updatePrefs({ hideDone })}
          showPriority={!!prefs.showPriority}
          sort={sort}
          onSort={(next) => updatePrefs({ sort: next })}
          onShowPriority={(showPriority) => updatePrefs({ showPriority })}
          renderGroupLabel={renderGroupLabel}
          onToggleGroup={toggleGroup}
          onOpen={openIssue}
          onPatch={(issueId, changes) => void patchIssue(issueId, changes)}
          onLogTime={setLogTimeFor}
        />
        {logTimeFor && (
          <LogTimeModal
            workspaceSlug={workspaceSlug}
            projectId={projectId}
            issueId={logTimeFor.id}
            isOpen
            onClose={() => setLogTimeFor(null)}
            title={`${project?.identifier}-${logTimeFor.sequence_id} ${logTimeFor.name}`}
          />
        )}
      </>
    );

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden">
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-subtle px-page-x py-2">
        <div className="flex items-center gap-1 text-caption-md-regular text-secondary">
          <span>Group</span>
          {[0, 1, 2].map((index) =>
            index <= prefs.levels.length ? (
              <span key={index} className="flex items-center gap-1">
                {index > 0 && <ChevronRight className="size-3 text-tertiary" />}
                <select
                  aria-label={index === 0 ? "Group by" : `Then group by (level ${index + 1})`}
                  className={selectClass}
                  value={prefs.levels[index] ?? ""}
                  onChange={(event) => setLevel(index, event.target.value as TPlannerGroupKey | "")}
                >
                  <option value="">{index === 0 ? "None" : "—"}</option>
                  {GROUP_OPTIONS.filter(
                    (option) => option.key === prefs.levels[index] || !prefs.levels.includes(option.key)
                  ).map((option) => (
                    <option key={option.key} value={option.key}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </span>
            ) : null
          )}
        </div>
        <div className="flex items-center gap-1">
          {PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => {
                updatePrefs({ levels: preset.levels });
                setCollapsed(new Set());
              }}
              className={`rounded-md border px-2 py-0.5 text-caption-sm-medium ${
                preset.levels.join() === prefs.levels.join()
                  ? "border-accent-strong bg-layer-1 text-primary"
                  : "border-subtle text-secondary hover:bg-layer-1"
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <PlannerPeopleFilter personIds={personIds} selected={people} onChange={setPeople} />
          <label className="flex h-7 items-center gap-1 rounded-md border border-subtle px-2">
            <Search className="size-3.5 text-tertiary" />
            <input
              aria-label="Search work items"
              className="w-36 bg-transparent text-caption-md-regular outline-none"
              placeholder="Search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <select
            aria-label="Filter by lead"
            className={selectClass}
            value={leadFilter ?? ""}
            onChange={(event) => setLeadFilter(event.target.value || null)}
          >
            <option value="">All leads</option>
            {leadIds.map((id) => (
              <option key={id} value={id}>
                {memberName(id)}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by reviewer"
            className={selectClass}
            value={reviewerFilter ?? ""}
            onChange={(event) => setReviewerFilter(event.target.value || null)}
          >
            <option value={REVIEWING_ME}>Reviewing: me</option>
            <option value="">All reviewers</option>
            {reviewerIds.map((id) => (
              <option key={id} value={id}>
                {memberName(id)}
              </option>
            ))}
          </select>
          <select
            aria-label="Sort work items"
            title="Order of the work items in each group"
            className={selectClass}
            value={sort}
            onChange={(event) => updatePrefs({ sort: event.target.value as TPlannerSort })}
          >
            {SORTS.map((option) => (
              <option key={option.key} value={option.key}>
                Sort: {option.label}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1 text-caption-md-regular text-secondary">
            <input
              type="checkbox"
              checked={prefs.hideDone}
              onChange={(event) => updatePrefs({ hideDone: event.target.checked })}
            />
            Hide done
          </label>
          <label className="flex items-center gap-1 text-caption-md-regular text-secondary">
            <input
              type="checkbox"
              checked={!!prefs.showPriority}
              onChange={(event) => updatePrefs({ showPriority: event.target.checked })}
            />
            Show priority
          </label>
          <div className="flex overflow-hidden rounded-md border border-subtle" role="group" aria-label="Zoom">
            {(Object.keys(ZOOMS) as TZoom[]).map((zoom) => (
              <button
                key={zoom}
                type="button"
                aria-pressed={prefs.zoom === zoom}
                onClick={() => updatePrefs({ zoom })}
                className={`px-2 py-0.5 text-caption-sm-medium capitalize ${
                  prefs.zoom === zoom ? "bg-layer-1 text-primary" : "text-secondary"
                }`}
              >
                {zoom}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={scrollToToday}
            className="rounded-md border border-subtle px-2 py-0.5 text-caption-sm-medium text-secondary hover:bg-layer-1"
          >
            Today
          </button>
        </div>
      </div>

      {/* summary + legend */}
      <div className="flex flex-wrap items-center gap-3 px-page-x py-1.5 text-caption-sm-regular text-tertiary">
        <span>
          {totals.count} work items · <span className="text-danger-primary">{totals.late} late</span> ·{" "}
          <span style={{ color: BAR_STYLE.on_hold.fill }}>{totals.onHold} on hold</span>
          {!groupsByParent && parentIds.size > 0 && (
            <span title="Epics are work items with sub-items. Group by Parent to see each one with its tickets under it.">
              {" "}
              · {parentIds.size} {parentIds.size === 1 ? "epic" : "epics"} hidden
            </span>
          )}
        </span>
        {prefs.showPriority && (
          <span className="hidden items-center gap-2 md:flex">
            {(["urgent", "high", "medium", "low"] as const).map((priority) => (
              <span key={priority} className="flex items-center gap-1 capitalize">
                <PriorityIcon priority={priority} size={11} />
                {priority}
              </span>
            ))}
            <span className="text-placeholder">|</span>
          </span>
        )}
        <span className="hidden items-center gap-2 md:flex">
          {Object.entries(BAR_STYLE).map(([key, style]) => (
            <span key={key} className="flex items-center gap-1">
              <span className="h-2 w-3 rounded-sm" style={{ backgroundColor: style.fill }} />
              {style.label}
            </span>
          ))}
        </span>
        <span className="ml-auto">
          Drag a bar to move it, its ends to change start or due. Double-click a row to schedule.
        </span>
      </div>

      {/* sheet + timeline */}
      <div className="relative flex min-h-0 flex-1">
        <div
          ref={scrollRef}
          className="relative min-w-0 flex-1 overflow-auto"
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => setDrag(null)}
        >
          {isLoading && !issues && <p className="p-4 text-body-sm-regular text-tertiary">Loading work items...</p>}
          {issues && (
            <div style={{ width: sheetWidth + timelineWidth }} className="relative">
              {/* header */}
              <div className="sticky top-0 z-20 flex bg-surface-1" style={{ height: HEADER_HEIGHT }}>
                <div
                  data-sheet
                  className="sticky left-0 z-30 overflow-hidden border-r border-b border-subtle bg-surface-1"
                  style={{ width: sheetWidth }}
                >
                  <div className="flex h-full items-end" style={{ width: gridWidth, marginLeft: SHEET_SHIFT }}>
                    {COLUMNS.map((column) => (
                      <div
                        key={column.key}
                        className={`relative flex-shrink-0 truncate px-2 pb-1.5 text-caption-sm-medium text-tertiary ${
                          column.key === "name" ? "sticky left-0 z-[1] h-full content-end bg-surface-1" : ""
                        }`}
                        style={{ width: widths[column.key] }}
                      >
                        {column.label}
                        {/* drag to resize, double-click to reset */}
                        <div
                          role="separator"
                          aria-orientation="vertical"
                          aria-label={`Resize ${column.label} column`}
                          title="Drag to resize, double-click to reset"
                          onPointerDown={(event) => startColumnResize(column.key, event)}
                          onDoubleClick={() => resetColumnWidth(column.key)}
                          className="absolute top-0 right-0 z-10 h-full w-1.5 cursor-col-resize hover:bg-accent-primary/40"
                        />
                      </div>
                    ))}
                  </div>
                </div>
                <div className="relative border-b border-subtle" style={{ width: timelineWidth }}>
                  {monthMarks.map((mark) => (
                    <div
                      key={mark.day}
                      className="absolute top-1 truncate border-l border-subtle pl-1 text-caption-sm-medium text-secondary"
                      style={{ left: xOf(mark.day) }}
                    >
                      {mark.label}
                    </div>
                  ))}
                  {tickDays.map((day) => (
                    <div
                      key={day}
                      className={`absolute bottom-1 text-center text-caption-xs-regular ${
                        day === today ? "font-semibold text-accent-primary" : "text-tertiary"
                      }`}
                      style={{ left: xOf(day), width: prefs.zoom === "day" ? pxPerDay : pxPerDay * 7 }}
                    >
                      {prefs.zoom === "day" ? fromDay(day).slice(8) : fromDay(day).slice(5).replace("-", "/")}
                    </div>
                  ))}
                </div>
              </div>

              {/* body background: weekends + today line */}
              <div
                className="pointer-events-none absolute"
                style={{ left: sheetWidth, top: HEADER_HEIGHT, width: timelineWidth, height: rows.length * ROW_HEIGHT }}
              >
                {prefs.zoom === "day" &&
                  Array.from({ length: totalDays }, (_, i) => rangeStart + i)
                    .filter(isWeekend)
                    .map((day) => (
                      <div
                        key={day}
                        className="absolute top-0 h-full bg-layer-1"
                        style={{ left: xOf(day), width: pxPerDay }}
                      />
                    ))}
                <div
                  className="absolute top-0 h-full w-px bg-accent-primary"
                  style={{ left: xOf(today) + pxPerDay / 2 }}
                  title="Today"
                />
              </div>

              {rows.length === 0 && (
                <p className="sticky left-0 p-4 text-body-sm-regular text-tertiary">No work items match.</p>
              )}

              {rows.map((row, rowIndex) => {
                const band = bandColor(bands[rowIndex]);
                // a coloured edge on every row of a top-level group, and a tint on its header
                const edge = band ? `inset 4px 0 0 ${band}` : undefined;
                const tint = band ? `linear-gradient(${band}1f, ${band}1f)` : undefined;
                if (row.kind === "group") {
                  const { rollup } = row;
                  const progress = rollup.total ? Math.round((rollup.done / rollup.total) * 100) : 0;
                  const isTop = row.depth === 0;
                  return (
                    <div key={row.key} className="group/header flex" style={{ height: ROW_HEIGHT }}>
                      <div
                        data-sheet
                        className="sticky left-0 z-10 overflow-hidden border-r border-b border-subtle bg-layer-1"
                        style={{ width: sheetWidth, boxShadow: edge, backgroundImage: isTop ? tint : undefined }}
                      >
                        <div
                          className={`flex h-full items-center gap-2 pr-2 text-primary ${
                            isTop ? "text-body-xs-semibold" : "text-body-xs-medium"
                          }`}
                          style={{ width: sheetWidth, paddingLeft: 8 + row.depth * 16 }}
                        >
                          <GroupCheckbox
                            ids={row.issueIds}
                            selected={selected}
                            onToggle={() => setSelected((current) => toggleMany(current, row.issueIds))}
                          />
                          <button
                            type="button"
                            aria-label={row.collapsed ? "Expand group" : "Collapse group"}
                            aria-expanded={!row.collapsed}
                            onClick={() => toggleGroup(row.key)}
                            className="flex size-5 items-center justify-center rounded-sm hover:bg-layer-2"
                          >
                            {row.collapsed ? (
                              <ChevronRight className="size-3.5" />
                            ) : (
                              <ChevronDown className="size-3.5" />
                            )}
                          </button>
                          <span className="min-w-0 truncate">{renderGroupLabel(row)}</span>
                          <span className="text-caption-sm-regular text-tertiary">{rollup.total}</span>
                          <span className="ml-auto flex items-center gap-2 text-caption-sm-regular text-tertiary">
                            {rollup.late > 0 && <span className="text-danger-primary">{rollup.late} late</span>}
                            {rollup.onHold > 0 && (
                              <span style={{ color: BAR_STYLE.on_hold.fill }}>{rollup.onHold} held</span>
                            )}
                            <span title="Done">{progress}%</span>
                          </span>
                        </div>
                      </div>
                      <div
                        className="relative border-b border-subtle bg-layer-1/50"
                        style={{ width: timelineWidth, backgroundImage: isTop ? tint : undefined }}
                      >
                        {rollup.start !== null && rollup.end !== null && (
                          <div
                            className={`absolute overflow-hidden rounded-full bg-layer-3 ${
                              row.groupBy === "parent" && row.value !== NONE_VALUE ? "top-2.5 h-4" : "top-3 h-2.5"
                            }`}
                            style={{
                              left: xOf(rollup.start),
                              width: Math.max(pxPerDay, (rollup.end - rollup.start + 1) * pxPerDay),
                            }}
                            title={`${fromDay(rollup.start)} → ${fromDay(rollup.end)} · ${progress}% done`}
                          >
                            <div
                              className="h-full"
                              style={{ width: `${progress}%`, backgroundColor: band ?? "#46A758", opacity: 0.75 }}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }

                const { issue } = row;
                const state = issue.state_id ? states[issue.state_id] : undefined;
                const status = barStatus(issue, state, today);
                const [start, end] = datesFor(issue);
                const barStart = start ?? end;
                const barEnd = end ?? start;
                const style = BAR_STYLE[status];
                const isOpen = status !== "done" && status !== "cancelled";
                const days = workingDays(start, end);
                const actualEnd = toDay(issue.actual_end_date);
                const isSelected = selected.has(issue.id);
                const finishedLate = actualEnd !== null && end !== null && actualEnd > end;
                const priority = prefs.showPriority ? issue.priority : null;
                const hot = priority === "urgent" || priority === "high";
                const wash = isSelected
                  ? "linear-gradient(rgba(62,99,221,.14), rgba(62,99,221,.14))"
                  : priorityTint(priority);
                const nameEdge = hot
                  ? [edge, `inset ${edge ? 7 : 3}px 0 0 var(--priority-${priority})`].filter(Boolean).join(", ")
                  : edge;

                return (
                  <div key={row.key} className="group flex" style={{ height: ROW_HEIGHT }}>
                    {/* sheet cells */}
                    <div
                      data-sheet
                      className="sticky left-0 z-10 overflow-hidden border-r border-b border-subtle bg-surface-1 group-hover:bg-layer-1 focus-within:z-[15] hover:z-[15]"
                      style={{
                        width: sheetWidth,
                        boxShadow: edge,
                        backgroundImage: wash,
                      }}
                    >
                      <div className="flex h-full items-center" style={{ width: gridWidth, marginLeft: SHEET_SHIFT }}>
                        <div
                          className="sticky left-0 z-[1] flex h-full min-w-0 flex-shrink-0 items-center gap-1.5 bg-surface-1 px-2 group-hover:bg-layer-1"
                          style={{
                            width: widths.name,
                            paddingLeft: 8 + row.depth * 16,
                            boxShadow: nameEdge,
                            backgroundImage: wash,
                          }}
                        >
                          <input
                            type="checkbox"
                            aria-label={`Select ${project?.identifier}-${issue.sequence_id}`}
                            checked={isSelected}
                            onChange={() => undefined}
                            onClick={(event) => onRowCheck(issue.id, event.shiftKey)}
                            className={`size-3.5 flex-shrink-0 cursor-pointer accent-[#3E63DD] ${
                              selected.size > 0 ? "" : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                            }`}
                          />
                          <span className="size-2 flex-shrink-0 rounded-full" style={{ backgroundColor: style.fill }} />
                          {priority && priority !== "none" && (
                            <span
                              title={`${priority[0].toUpperCase()}${priority.slice(1)} priority`}
                              className="flex-shrink-0"
                            >
                              <PriorityIcon priority={priority as TIssuePriorities} size={12} />
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => openIssue(issue)}
                            className="min-w-0 truncate text-left text-body-xs-regular text-primary hover:underline"
                            title={issue.name}
                          >
                            <span className="text-tertiary">
                              {project?.identifier}-{issue.sequence_id}
                            </span>{" "}
                            {issue.name}
                          </button>
                          <button
                            type="button"
                            aria-label={`Log time on ${project?.identifier}-${issue.sequence_id}`}
                            title="Log time"
                            onClick={() => setLogTimeFor(issue)}
                            className="ml-auto flex-shrink-0 rounded-sm p-0.5 text-tertiary opacity-0 group-hover:opacity-100 hover:bg-layer-1 hover:text-primary focus:opacity-100"
                          >
                            <Timer className="size-3.5" />
                          </button>
                        </div>
                        <div style={{ width: widths.lead }} className="px-1">
                          <MemberDropdown
                            value={issue.lead_id ?? null}
                            onChange={(value) => void patchIssue(issue.id, { lead_id: value })}
                            projectId={projectId}
                            multiple={false}
                            showUserDetails
                            placeholder="Lead"
                            buttonVariant="transparent-with-text"
                            buttonClassName="text-caption-sm-regular"
                            buttonContainerClassName="w-full text-left"
                            renderByDefault={false}
                          />
                        </div>
                        <div style={{ width: widths.reviewer }} className="px-1">
                          <MemberDropdown
                            value={issue.reviewer_id ?? null}
                            onChange={(value) => void patchIssue(issue.id, { reviewer_id: value })}
                            projectId={projectId}
                            multiple={false}
                            showUserDetails
                            placeholder="Reviewer"
                            buttonVariant="transparent-with-text"
                            buttonClassName="text-caption-sm-regular"
                            buttonContainerClassName="w-full text-left"
                            renderByDefault={false}
                          />
                        </div>
                        <div style={{ width: widths.assignees }} className="px-1">
                          <MemberDropdown
                            value={issue.assignee_ids ?? []}
                            onChange={(value) => void patchIssue(issue.id, { assignee_ids: value })}
                            projectId={projectId}
                            multiple
                            placeholder="Assign"
                            buttonVariant={
                              issue.assignee_ids?.length > 1 ? "transparent-without-text" : "transparent-with-text"
                            }
                            buttonClassName="text-caption-sm-regular"
                            buttonContainerClassName="w-full text-left"
                            renderByDefault={false}
                          />
                        </div>
                        <div style={{ width: widths.state }} className="px-1">
                          <StateDropdown
                            value={issue.state_id ?? undefined}
                            onChange={(value) => void patchIssue(issue.id, { state_id: value })}
                            projectId={projectId}
                            buttonVariant="transparent-with-text"
                            buttonClassName="text-caption-sm-regular"
                            buttonContainerClassName="w-full text-left"
                            renderByDefault={false}
                          />
                        </div>
                        <div style={{ width: widths.start }} className="px-1">
                          <DateDropdown
                            value={start === null ? null : fromDay(start)}
                            onChange={(value) =>
                              void patchIssue(issue.id, { start_date: value ? fromDay(toDay(localIso(value))!) : null })
                            }
                            maxDate={end !== null ? new Date(`${fromDay(end)}T00:00:00`) : undefined}
                            placeholder="Start"
                            buttonVariant="transparent-with-text"
                            buttonClassName="text-caption-sm-regular"
                            buttonContainerClassName="w-full text-left"
                            renderByDefault={false}
                          />
                        </div>
                        <div style={{ width: widths.due }} className="px-1">
                          <DateDropdown
                            value={end === null ? null : fromDay(end)}
                            onChange={(value) =>
                              void patchIssue(issue.id, {
                                target_date: value ? fromDay(toDay(localIso(value))!) : null,
                              })
                            }
                            minDate={start !== null ? new Date(`${fromDay(start)}T00:00:00`) : undefined}
                            placeholder="Due"
                            buttonVariant="transparent-with-text"
                            buttonClassName={`text-caption-sm-regular ${status === "late" ? "text-danger-primary" : ""}`}
                            buttonContainerClassName="w-full text-left"
                            renderByDefault={false}
                          />
                        </div>
                        <div style={{ width: widths.actual }} className="px-1">
                          <DateDropdown
                            value={issue.actual_end_date ?? null}
                            onChange={(value) =>
                              void patchIssue(issue.id, {
                                actual_end_date: value ? fromDay(toDay(localIso(value))!) : null,
                              })
                            }
                            minDate={start !== null ? new Date(`${fromDay(start)}T00:00:00`) : undefined}
                            placeholder="—"
                            buttonVariant="transparent-with-text"
                            buttonClassName={`text-caption-sm-regular ${finishedLate ? "text-danger-primary" : ""}`}
                            buttonContainerClassName="w-full text-left"
                            renderByDefault={false}
                          />
                        </div>
                        <div
                          style={{ width: widths.days }}
                          className="px-2 text-right text-caption-sm-regular text-tertiary"
                          title="Working days"
                        >
                          {days ?? "–"}
                        </div>
                      </div>
                    </div>

                    {/* timeline cell */}
                    <div
                      className="relative border-b border-subtle"
                      style={{ width: timelineWidth, backgroundImage: isSelected ? undefined : priorityTint(priority) }}
                      onDoubleClick={(event) => {
                        if (barStart !== null) return;
                        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
                        const day = rangeStart + Math.floor((event.clientX - rect.left) / pxPerDay);
                        void patchIssue(issue.id, { start_date: fromDay(day), target_date: fromDay(day) });
                      }}
                    >
                      {/* when the work actually finished: a flag, red when it was after the due date */}
                      {actualEnd !== null && (
                        <div
                          className="pointer-events-none absolute top-1 h-7 w-0.5 rounded-full"
                          style={{
                            left: xOf(actualEnd) + pxPerDay / 2 - 1,
                            backgroundColor: finishedLate ? "#E5484D" : "#46A758",
                          }}
                          title={`Finished ${fromDay(actualEnd)}`}
                        />
                      )}
                      {barStart !== null && barEnd !== null && (
                        <>
                          {/* late tail: from the due date to today */}
                          {isOpen && status === "late" && end !== null && end < today && (
                            <div
                              className="absolute top-[13px] h-2.5 rounded-r-sm"
                              style={{
                                left: xOf(end + 1),
                                width: (today - end) * pxPerDay,
                                backgroundImage:
                                  "repeating-linear-gradient(45deg, rgba(229,72,77,.45) 0 4px, transparent 4px 8px)",
                              }}
                              title={`${today - end} days past due`}
                            />
                          )}
                          {start === null || end === null ? (
                            // a single date: draw a milestone diamond
                            <div
                              className="absolute top-[11px] size-3.5 rotate-45 cursor-grab rounded-[2px]"
                              style={{ left: xOf(barStart) + pxPerDay / 2 - 7, backgroundColor: style.fill }}
                              onPointerDown={(event) => onBarPointerDown(event, issue.id, "move")}
                              title={`${issue.name} · ${fromDay(barStart)}`}
                            />
                          ) : (
                            <div
                              className="shadow-sm absolute top-2 flex h-5 cursor-grab items-center overflow-hidden rounded-md text-caption-xs-medium text-white"
                              style={{
                                left: xOf(barStart),
                                width: Math.max(pxPerDay, (barEnd - barStart + 1) * pxPerDay),
                                backgroundColor: style.fill,
                                backgroundImage:
                                  status === "on_hold"
                                    ? "repeating-linear-gradient(135deg, rgba(255,255,255,.25) 0 5px, transparent 5px 10px)"
                                    : undefined,
                              }}
                              onPointerDown={(event) => onBarPointerDown(event, issue.id, "move")}
                              title={`${issue.name} · ${fromDay(barStart)} → ${fromDay(barEnd)} · ${style.label}`}
                            >
                              <span
                                className="h-full w-1.5 flex-shrink-0 cursor-ew-resize bg-black/10"
                                onPointerDown={(event) => onBarPointerDown(event, issue.id, "start")}
                              />
                              <span className="min-w-0 flex-1 truncate px-1">
                                {pxPerDay * (barEnd - barStart + 1) > 60 ? issue.name : ""}
                              </span>
                              <span
                                className="h-full w-1.5 flex-shrink-0 cursor-ew-resize bg-black/10"
                                onPointerDown={(event) => onBarPointerDown(event, issue.id, "end")}
                              />
                            </div>
                          )}
                          {/* name next to short bars */}
                          {pxPerDay * (barEnd - barStart + 1) <= 60 && (
                            <span
                              className="pointer-events-none absolute top-2.5 truncate text-caption-xs-regular text-secondary"
                              style={{ left: xOf(barEnd) + pxPerDay + 6, maxWidth: 220 }}
                            >
                              {issue.name}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}

              {/* the sheet's own sideways scrollbar, pinned under it; trackpads and shift+wheel drive it too */}
              <div
                ref={sheetBarRef}
                data-sheet
                onScroll={syncSheetScroll}
                aria-label="Scroll the sheet sideways"
                className={`sticky bottom-0 left-0 z-30 overflow-x-auto overflow-y-hidden bg-surface-1 ${
                  gridWidth > sheetWidth ? "border-t border-r border-subtle" : ""
                }`}
                style={{ width: sheetWidth, height: gridWidth > sheetWidth ? 12 : 0 }}
              >
                <div style={{ width: gridWidth, height: 1 }} />
              </div>
            </div>
          )}
        </div>
        {issues && (
          // the sheet is pinned to the left of the scroll area, so its right edge is always at the sheet width
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the sheet and the timeline"
            title="Drag to show more or less of the sheet; double-click to reset the sheet and its columns"
            onPointerDown={startSheetResize}
            onDoubleClick={() => updatePrefs({ widths: {}, sheetWidth: undefined })}
            className="group absolute top-0 bottom-0 z-40 w-2 -translate-x-1/2 cursor-col-resize"
            style={{ left: sheetWidth }}
          >
            <div
              className={`mx-auto h-full w-0.5 transition-colors group-hover:bg-accent-primary ${
                liveWidths || liveSheet !== null ? "bg-accent-primary" : "bg-transparent"
              }`}
            />
          </div>
        )}
      </div>

      {/* bulk actions for the selected work items */}
      {selectedIssues.length > 0 && (
        <div
          role="toolbar"
          aria-label="Change the selected work items"
          className="shadow-lg absolute bottom-4 left-1/2 z-40 flex max-w-[calc(100%-32px)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-lg border border-subtle bg-surface-1 px-3 py-2"
        >
          <span className="text-body-xs-medium whitespace-nowrap text-primary">
            {selectedIssues.length} selected{isBulkSaving ? " · saving…" : ""}
          </span>
          <button
            type="button"
            onClick={() => setSelected(new Set(visibleIssues.map((issue) => issue.id)))}
            className="text-caption-sm-medium whitespace-nowrap text-accent-primary hover:underline"
          >
            Select all {visibleIssues.length}
          </button>
          <span className="h-5 w-px bg-layer-3" />
          <div className="w-32">
            <MemberDropdown
              value={null}
              onChange={(value) =>
                void bulkUpdate("Lead set", (issue) => (issue.lead_id === value ? null : { lead_id: value }))
              }
              projectId={projectId}
              multiple={false}
              showUserDetails
              placeholder="Set lead"
              buttonVariant="border-with-text"
              buttonClassName="text-caption-sm-regular"
              buttonContainerClassName="w-full text-left"
              disabled={isBulkSaving}
            />
          </div>
          <div className="w-32">
            <MemberDropdown
              value={null}
              onChange={(value) =>
                void bulkUpdate("Reviewer set", (issue) =>
                  issue.reviewer_id === value ? null : { reviewer_id: value }
                )
              }
              projectId={projectId}
              multiple={false}
              showUserDetails
              placeholder="Set reviewer"
              buttonVariant="border-with-text"
              buttonClassName="text-caption-sm-regular"
              buttonContainerClassName="w-full text-left"
              disabled={isBulkSaving}
            />
          </div>
          <div className="flex items-center gap-1">
            <select
              aria-label="How to change assignees"
              className={selectClass}
              value={assigneeMode}
              onChange={(event) => setAssigneeMode(event.target.value as TAssigneeMode)}
              disabled={isBulkSaving}
            >
              <option value="add">Add assignees</option>
              <option value="replace">Replace assignees</option>
              <option value="remove">Remove assignees</option>
            </select>
            <div className="w-28">
              <MemberDropdown
                value={pickedAssignees}
                onChange={(value) => setPickedAssignees(value)}
                onClose={applyPickedAssignees}
                projectId={projectId}
                multiple
                showUserDetails
                placeholder="Pick people"
                buttonVariant="border-with-text"
                buttonClassName="text-caption-sm-regular"
                buttonContainerClassName="w-full text-left"
                disabled={isBulkSaving}
              />
            </div>
          </div>
          <div className="w-32">
            <StateDropdown
              value={undefined}
              onChange={(value) => void bulkState(value)}
              projectId={projectId}
              buttonVariant="border-with-text"
              buttonClassName="text-caption-sm-regular"
              buttonContainerClassName="w-full text-left"
              placeholder="Set state"
              disabled={isBulkSaving}
            />
          </div>
          <div className="w-28">
            <DateDropdown
              value={null}
              onChange={(value) => {
                if (!value) return;
                const day = fromDay(toDay(localIso(value))!);
                void bulkUpdate("Start date set", (issue) =>
                  issue.start_date === day || (issue.target_date && issue.target_date < day)
                    ? null
                    : { start_date: day }
                );
              }}
              placeholder="Set start"
              buttonVariant="border-with-text"
              buttonClassName="text-caption-sm-regular"
              buttonContainerClassName="w-full text-left"
              disabled={isBulkSaving}
            />
          </div>
          <div className="w-28">
            <DateDropdown
              value={null}
              onChange={(value) => {
                if (!value) return;
                const day = fromDay(toDay(localIso(value))!);
                void bulkUpdate("Due date set", (issue) =>
                  issue.target_date === day || (issue.start_date && issue.start_date > day)
                    ? null
                    : { target_date: day }
                );
              }}
              placeholder="Set due"
              buttonVariant="border-with-text"
              buttonClassName="text-caption-sm-regular"
              buttonContainerClassName="w-full text-left"
              disabled={isBulkSaving}
            />
          </div>
          <button
            type="button"
            aria-label="Clear selection"
            title="Clear selection (Esc)"
            onClick={clearSelection}
            className="flex size-6 items-center justify-center rounded-sm text-secondary hover:bg-layer-1"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
      {logTimeFor && (
        <LogTimeModal
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          issueId={logTimeFor.id}
          isOpen
          onClose={() => setLogTimeFor(null)}
          title={`${project?.identifier}-${logTimeFor.sequence_id} ${logTimeFor.name}`}
        />
      )}
    </div>
  );
});

/** Group header checkbox: ticked when everything under it is selected, dashed when only some are. */
function GroupCheckbox(props: { ids: string[]; selected: ReadonlySet<string>; onToggle: () => void }) {
  const { ids, selected, onToggle } = props;
  const count = ids.filter((id) => selected.has(id)).length;
  return (
    <input
      type="checkbox"
      aria-label="Select everything in this group"
      checked={count > 0 && count === ids.length}
      ref={(element) => {
        if (element) element.indeterminate = count > 0 && count < ids.length;
      }}
      onChange={onToggle}
      className={`size-3.5 flex-shrink-0 cursor-pointer accent-[#3E63DD] ${
        selected.size > 0 ? "" : "opacity-0 group-hover/header:opacity-100 focus:opacity-100"
      }`}
    />
  );
}

/** Date picked in the viewer's calendar -> "YYYY-MM-DD" in that calendar. */
const localIso = (value: Date): string =>
  `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
