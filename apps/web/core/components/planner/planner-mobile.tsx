/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { ReactNode } from "react";
import { observer } from "mobx-react";
import { ChevronDown, ChevronRight, Search, Timer, X } from "lucide-react";
import { PriorityIcon } from "@plane/propel/icons";
import type { TIssue, TIssuePriorities } from "@plane/types";
// components
import { DateDropdown } from "@/components/dropdowns/date";
import { MemberDropdown } from "@/components/dropdowns/member/dropdown";
import { StateDropdown } from "@/components/dropdowns/state/dropdown";
// local
import type {
  TDueNote,
  TPlannerGroupKey,
  TPlannerGroupRow,
  TPlannerIssue,
  TPlannerRow,
  TPlannerSort,
  TPlannerStateInfo,
} from "./planner-utils";
import { PlannerPeopleFilter } from "./planner-people-filter";
import {
  BAR_STYLE,
  PRESETS,
  REVIEWING_ME,
  SORTS,
  bandColor,
  barStatus,
  dueNote,
  fromDay,
  priorityTint,
  toDay,
} from "./planner-utils";

const shortDate = (day: number) =>
  new Date(`${fromDay(day)}T00:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

const describeNote = (note: TDueNote): { text: string; className: string } => {
  switch (note.kind) {
    case "done":
      return {
        text: note.day === null ? "Done" : `Done ${shortDate(note.day)}`,
        className: note.late ? "text-danger-primary" : "text-success-primary",
      };
    case "cancelled":
      return { text: "Cancelled", className: "text-tertiary" };
    case "late":
      return { text: `${note.days}d late`, className: "bg-danger-subtle text-danger-primary" };
    case "due":
      return {
        text: note.days === 0 ? "Due today" : note.days === 1 ? "Due tomorrow" : `Due in ${note.days}d`,
        className: note.days <= 2 ? "bg-warning-subtle text-warning-primary" : "text-secondary",
      };
    case "starts":
      return { text: `Starts ${shortDate(note.day)}`, className: "text-secondary" };
    default:
      return { text: "No dates", className: "text-placeholder" };
  }
};

type Props = {
  projectId: string;
  projectIdentifier?: string;
  rows: TPlannerRow[];
  bands: number[];
  states: Record<string, TPlannerStateInfo>;
  today: number;
  isLoading: boolean;
  hasIssues: boolean;
  totals: { count: number; late: number; onHold: number };
  // toolbar
  search: string;
  onSearch: (value: string) => void;
  levels: TPlannerGroupKey[];
  onLevels: (levels: TPlannerGroupKey[]) => void;
  leadFilter: string | null;
  onLeadFilter: (id: string | null) => void;
  leadIds: string[];
  personIds: string[];
  people: ReadonlySet<string>;
  onPeople: (people: Set<string>) => void;
  reviewerFilter: string | null;
  onReviewerFilter: (id: string | null) => void;
  reviewerIds: string[];
  memberName: (id: string) => string;
  hideDone: boolean;
  onHideDone: (hide: boolean) => void;
  showPriority: boolean;
  sort: TPlannerSort;
  onSort: (sort: TPlannerSort) => void;
  onShowPriority: (show: boolean) => void;
  // rows
  renderGroupLabel: (row: TPlannerGroupRow) => ReactNode;
  onToggleGroup: (key: string) => void;
  onOpen: (issue: TPlannerIssue) => void;
  onPatch: (issueId: string, changes: Partial<TIssue>) => void;
  onLogTime: (issue: TPlannerIssue) => void;
};

const chip =
  "h-9 flex-shrink-0 rounded-md border border-subtle bg-layer-1 px-2 text-caption-md-regular text-primary outline-none";

/**
 * The planner on a phone: the same groups and filters as the desktop sheet, as a list of cards. A timeline
 * doesn't fit a phone, so each card says where its work item stands instead ("3d late", "Due in 2d"); state,
 * dates and assignees can be changed right on the card, and tapping the name opens the work item.
 */
export const PlannerMobile = observer(function PlannerMobile(props: Props) {
  const { rows, bands, states, today, projectId } = props;
  const preset = PRESETS.find((option) => option.levels.join() === props.levels.join());

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      <div className="flex flex-col gap-2 border-b border-subtle px-3 pt-3 pb-2">
        <label className="flex h-10 items-center gap-2 rounded-md border border-subtle px-3">
          <Search className="size-4 flex-shrink-0 text-tertiary" />
          <input
            aria-label="Search work items"
            // 16px, so the phone doesn't zoom in when it gets focus
            className="min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-placeholder"
            placeholder="Search work items"
            value={props.search}
            onChange={(event) => props.onSearch(event.target.value)}
          />
          {props.search && (
            <button type="button" aria-label="Clear search" onClick={() => props.onSearch("")} className="p-1">
              <X className="size-4 text-tertiary" />
            </button>
          )}
        </label>
        <PlannerPeopleFilter
          personIds={props.personIds}
          selected={props.people}
          onChange={props.onPeople}
          max={7}
          size={32}
        />
        <div className="-mx-3 flex items-center gap-2 overflow-x-auto px-3 pb-0.5">
          <select
            aria-label="Group by"
            className={chip}
            value={preset ? preset.label : ""}
            onChange={(event) => {
              const picked = PRESETS.find((option) => option.label === event.target.value);
              if (picked) props.onLevels(picked.levels);
            }}
          >
            {!preset && <option value="">Custom grouping</option>}
            {PRESETS.map((option) => (
              <option key={option.label} value={option.label}>
                {option.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by lead"
            className={chip}
            value={props.leadFilter ?? ""}
            onChange={(event) => props.onLeadFilter(event.target.value || null)}
          >
            <option value="">All leads</option>
            {props.leadIds.map((id) => (
              <option key={id} value={id}>
                {props.memberName(id)}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by reviewer"
            className={chip}
            value={props.reviewerFilter ?? ""}
            onChange={(event) => props.onReviewerFilter(event.target.value || null)}
          >
            <option value={REVIEWING_ME}>Reviewing: me</option>
            <option value="">All reviewers</option>
            {props.reviewerIds.map((id) => (
              <option key={id} value={id}>
                {props.memberName(id)}
              </option>
            ))}
          </select>
          <select
            aria-label="Sort work items"
            className={chip}
            value={props.sort}
            onChange={(event) => props.onSort(event.target.value as TPlannerSort)}
          >
            {SORTS.map((option) => (
              <option key={option.key} value={option.key}>
                Sort: {option.label}
              </option>
            ))}
          </select>
          <label className={`${chip} flex items-center gap-1.5 text-secondary`}>
            <input
              type="checkbox"
              checked={props.hideDone}
              onChange={(event) => props.onHideDone(event.target.checked)}
            />
            Hide done
          </label>
          <label className={`${chip} flex items-center gap-1.5 text-secondary`}>
            <input
              type="checkbox"
              checked={props.showPriority}
              onChange={(event) => props.onShowPriority(event.target.checked)}
            />
            Priority
          </label>
        </div>
        <div className="text-caption-sm-regular text-tertiary">
          {props.totals.count} work items · <span className="text-danger-primary">{props.totals.late} late</span> ·{" "}
          <span style={{ color: BAR_STYLE.on_hold.fill }}>{props.totals.onHold} on hold</span>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[calc(env(safe-area-inset-bottom)+24px)]">
        {props.isLoading && !props.hasIssues && (
          <p className="p-4 text-body-sm-regular text-tertiary">Loading work items...</p>
        )}
        {props.hasIssues && rows.length === 0 && (
          <p className="p-4 text-body-sm-regular text-tertiary">No work items match.</p>
        )}
        <ul>
          {rows.map((row, rowIndex) => {
            const band = bandColor(bands[rowIndex]);
            const edge = band ? `inset 3px 0 0 ${band}` : undefined;
            if (row.kind === "group") {
              const { rollup } = row;
              const progress = rollup.total ? Math.round((rollup.done / rollup.total) * 100) : 0;
              const isTop = row.depth === 0;
              return (
                <li key={row.key}>
                  <button
                    type="button"
                    aria-expanded={!row.collapsed}
                    onClick={() => props.onToggleGroup(row.key)}
                    className={`flex w-full items-center gap-2 border-b border-subtle py-2.5 pr-3 text-left ${
                      isTop ? "bg-layer-1 text-body-sm-semibold" : "bg-layer-1/50 text-body-xs-medium"
                    }`}
                    style={{
                      paddingLeft: 12 + row.depth * 14,
                      boxShadow: edge,
                      backgroundImage: isTop && band ? `linear-gradient(${band}1f, ${band}1f)` : undefined,
                    }}
                  >
                    {row.collapsed ? (
                      <ChevronRight className="size-4 flex-shrink-0 text-tertiary" />
                    ) : (
                      <ChevronDown className="size-4 flex-shrink-0 text-tertiary" />
                    )}
                    <span className="min-w-0 truncate text-primary">{props.renderGroupLabel(row)}</span>
                    <span className="text-caption-sm-regular text-tertiary">{rollup.total}</span>
                    <span className="ml-auto flex flex-shrink-0 items-center gap-2 text-caption-sm-regular text-tertiary">
                      {rollup.late > 0 && <span className="text-danger-primary">{rollup.late} late</span>}
                      <span
                        className="relative h-1.5 w-10 overflow-hidden rounded-full bg-layer-3"
                        title={`${progress}% done`}
                      >
                        <span
                          className="absolute inset-y-0 left-0 rounded-full"
                          style={{ width: `${progress}%`, backgroundColor: band ?? BAR_STYLE.done.fill }}
                        />
                      </span>
                      <span className="w-8 text-right">{progress}%</span>
                    </span>
                  </button>
                </li>
              );
            }

            const { issue } = row;
            const state = issue.state_id ? states[issue.state_id] : undefined;
            const status = barStatus(issue, state, today);
            const note = describeNote(dueNote(issue, status, today));
            const start = toDay(issue.start_date);
            const end = toDay(issue.target_date);
            const finished = status === "done" || status === "cancelled";
            const priority = props.showPriority ? issue.priority : null;
            return (
              <li
                key={row.key}
                className="border-b border-subtle py-2.5 pr-3"
                style={{ paddingLeft: 12 + row.depth * 14, boxShadow: edge, backgroundImage: priorityTint(priority) }}
              >
                <div className="flex items-start gap-2">
                  <span
                    aria-label={BAR_STYLE[status].label}
                    className="mt-1.5 size-2.5 flex-shrink-0 rounded-full"
                    style={{ backgroundColor: BAR_STYLE[status].fill }}
                  />
                  {priority && priority !== "none" && (
                    <span className="mt-0.5 flex-shrink-0" aria-label={`${priority} priority`}>
                      <PriorityIcon priority={priority as TIssuePriorities} size={14} />
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => props.onOpen(issue)}
                    className={`line-clamp-2 min-w-0 flex-1 text-left text-body-sm-regular ${
                      finished ? "text-tertiary" : "text-primary"
                    }`}
                  >
                    <span className="text-tertiary">
                      {props.projectIdentifier}-{issue.sequence_id}
                    </span>{" "}
                    {issue.name}
                  </button>
                  <span
                    className={`mt-0.5 flex-shrink-0 rounded-sm px-1.5 py-0.5 text-caption-sm-regular ${note.className}`}
                  >
                    {note.text}
                  </span>
                  <button
                    type="button"
                    aria-label={`Log time on ${props.projectIdentifier}-${issue.sequence_id}`}
                    onClick={() => props.onLogTime(issue)}
                    className="-mt-1 -mr-1 flex size-8 flex-shrink-0 items-center justify-center rounded-md text-tertiary active:bg-layer-1"
                  >
                    <Timer className="size-4" />
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-4.5">
                  <div className="max-w-[45%]">
                    <StateDropdown
                      value={issue.state_id ?? undefined}
                      onChange={(value) => props.onPatch(issue.id, { state_id: value })}
                      projectId={projectId}
                      buttonVariant="border-with-text"
                      buttonClassName="text-caption-sm-regular h-8"
                      renderByDefault={false}
                    />
                  </div>
                  <DateDropdown
                    value={start === null ? null : fromDay(start)}
                    onChange={(value) => props.onPatch(issue.id, { start_date: value ? localIso(value) : null })}
                    maxDate={end !== null ? new Date(`${fromDay(end)}T00:00:00`) : undefined}
                    placeholder="Start"
                    buttonVariant="border-with-text"
                    buttonClassName="text-caption-sm-regular h-8"
                    renderByDefault={false}
                  />
                  <span className="text-tertiary">→</span>
                  <DateDropdown
                    value={end === null ? null : fromDay(end)}
                    onChange={(value) => props.onPatch(issue.id, { target_date: value ? localIso(value) : null })}
                    minDate={start !== null ? new Date(`${fromDay(start)}T00:00:00`) : undefined}
                    placeholder="Due"
                    buttonVariant="border-with-text"
                    buttonClassName={`text-caption-sm-regular h-8 ${status === "late" ? "text-danger-primary" : ""}`}
                    renderByDefault={false}
                  />
                  <div className="ml-auto">
                    <MemberDropdown
                      value={issue.assignee_ids ?? []}
                      onChange={(value) => props.onPatch(issue.id, { assignee_ids: value })}
                      projectId={projectId}
                      multiple
                      placeholder="Assign"
                      buttonVariant={issue.assignee_ids?.length ? "border-without-text" : "border-with-text"}
                      buttonClassName="text-caption-sm-regular h-8"
                      renderByDefault={false}
                    />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
});

/** Date picked in the viewer's calendar -> "YYYY-MM-DD" in that calendar. */
const localIso = (value: Date): string =>
  `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
