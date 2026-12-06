/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { ChevronLeft, ChevronRight, Layers, Plus, X } from "lucide-react";
import { Button } from "@plane/propel/button";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import { CustomSearchSelect, CustomSelect } from "@plane/ui";
// hooks
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useMember } from "@/hooks/store/use-member";
// services
import type {
  TActivityOption,
  TItemStatus,
  TTimesheetStatus,
  TWeek,
  TWeekRow,
  TWorkItemRef,
} from "@/services/timesheet.service";
import { timesheetService } from "@/services/timesheet.service";
// local
import {
  addDays,
  dayLabel,
  formatDuration,
  formatHours,
  isWeekendIso,
  mondayOf,
  parseDuration,
  todayIso,
  weekLabel,
} from "./timesheet-utils";

export const STATUS_STYLE: Record<TTimesheetStatus, { label: string; className: string }> = {
  draft: { label: "Draft", className: "bg-layer-2 text-secondary" },
  submitted: { label: "Submitted", className: "bg-accent-primary/10 text-accent-primary" },
  approved: { label: "Approved", className: "bg-success-primary/10 text-success-primary" },
  rejected: { label: "Sent back", className: "bg-danger-primary/10 text-danger-primary" },
};

/** One work item's approval in a submitted week. */
export const ITEM_STATUS_STYLE: Record<TItemStatus, { label: string; className: string }> = {
  submitted: { label: "Waiting", className: STATUS_STYLE.submitted.className },
  approved: { label: "Approved", className: STATUS_STYLE.approved.className },
  rejected: { label: "Sent back", className: STATUS_STYLE.rejected.className },
};

/** A row is one work item and one activity (none when its project has no activities). */
const rowKey = (row: { id: string; activity_id: string | null }) => `${row.id}|${row.activity_id ?? ""}`;
const cellKey = (row: { id: string; activity_id: string | null }, day: string) => `${rowKey(row)}|${day}`;

const errorMessage = (error: unknown, fallback: string) => (error as { error?: string } | undefined)?.error ?? fallback;

type Props = {
  workspaceSlug: string;
  /** only this project's work items (the project's Timesheets page); the week itself spans the workspace */
  projectId?: string;
  /** whose week; defaults to the viewer. Someone else's week is read-only. */
  memberId?: string;
  week: string;
  onWeekChange: (week: string) => void;
};

type TRow = TWorkItemRef & {
  project_id: string;
  activity_id: string | null;
  activity_name: string | null;
  epic: TWorkItemRef | null;
  entries: TWeek["rows"][number]["entries"];
  minutes: number;
  approval?: TWeekRow["approval"];
  approvers?: string[];
  /** put in the grid because the person moved it from one state to another this week; no hours yet */
  suggested?: boolean;
};

type TCandidate = TWeek["candidates"][number];

/** A work item in the "Add work item" picker, with its state when that says something. */
const toOption = (item: TCandidate) => ({
  value: item.id,
  query: `${item.identifier} ${item.name} ${item.epic?.name ?? ""}`,
  content: (
    <span className="flex min-w-0 items-center gap-2">
      <span className="flex-shrink-0 text-tertiary">{item.identifier}</span>
      <span className="truncate">{item.name}</span>
      {item.state_group === "completed" ? (
        <span className="flex-shrink-0 text-11 text-success-primary">Done</span>
      ) : item.state_group === "started" ? (
        <span className="flex-shrink-0 text-11 text-accent-primary">In progress</span>
      ) : null}
      {!item.mine && <span className="flex-shrink-0 text-11 text-placeholder">not yours</span>}
    </span>
  ),
});

export const TimesheetWeekGrid = observer(function TimesheetWeekGrid(props: Props) {
  const { workspaceSlug, projectId, memberId, week, onWeekChange } = props;
  const { getUserDetails } = useMember();
  const { setPeekIssue } = useIssueDetail();
  const key = `TIMESHEET_WEEK_${workspaceSlug}_${projectId ?? "all"}_${week}_${memberId ?? "me"}`;
  const { data, mutate, isLoading } = useSWR(key, () =>
    timesheetService.getWeek(workspaceSlug, week, { memberId, projectId })
  );
  // work items added to the grid this session that have no hours yet
  const [added, setAdded] = useState<TRow[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // suggested work items taken off the grid this session
  // suggestions taken off are remembered per week on this device
  const dismissedKey = `timesheet-dismissed:${workspaceSlug}:${week}`;
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  useEffect(() => {
    setAdded([]);
    setDrafts({});
    try {
      setDismissed(new Set(JSON.parse(window.localStorage.getItem(dismissedKey) ?? "[]") as string[]));
    } catch {
      setDismissed(new Set());
    }
  }, [week, memberId, dismissedKey]);
  const dismiss = (id: string) =>
    setDismissed((current) => {
      const next = new Set(current).add(id);
      try {
        window.localStorage.setItem(dismissedKey, JSON.stringify([...next]));
      } catch {
        // private mode or full storage: it is still off the week until the page reloads
      }
      return next;
    });

  const readOnly = !!memberId || !data || data.status === "submitted" || data.status === "approved";
  const rows: TRow[] = useMemo(() => {
    const logged = data?.rows ?? [];
    const keys = new Set(logged.map(rowKey));
    const extra = added.filter((row) => !keys.has(rowKey(row)));
    // work items the person moved along this week start in the grid, without hours, until dismissed
    const present = new Set([...logged, ...extra].map((row) => row.id));
    const editable = !memberId && data && data.status !== "submitted" && data.status !== "approved";
    const suggested: TRow[] = editable
      ? (data?.candidates ?? [])
          .filter((item) => item.moved && !present.has(item.id) && !dismissed.has(item.id))
          .map(
            (item): TRow => ({
              id: item.id,
              identifier: item.identifier,
              name: item.name,
              project_id: item.project_id,
              epic: item.epic,
              activity_id: null,
              activity_name: null,
              entries: {},
              minutes: 0,
              suggested: true,
            })
          )
      : [];
    return [...logged, ...extra, ...suggested];
  }, [data, added, dismissed, memberId]);
  /** Takes a work item off the week: a suggestion or a row added without hours just goes; a row with hours
   * has them cleared, after asking. */
  const removeRow = async (row: TRow) => {
    const logged = Object.entries(row.entries).filter(([, entry]) => entry.minutes > 0);
    const hours = formatHours(row.minutes);
    if (logged.length > 0 && !window.confirm(`Clear the ${hours}h logged on ${row.identifier} this week?`)) return;
    dismiss(row.id);
    setAdded((current) => current.filter((item) => item !== row));
    if (logged.length === 0) return;
    try {
      const next = await timesheetService.saveEntries(
        workspaceSlug,
        week,
        logged.map(([day]) => ({ issue_id: row.id, activity_id: row.activity_id, day, minutes: 0 })),
        projectId
      );
      await mutate(next, { revalidate: false });
      setToast({ type: TOAST_TYPE.SUCCESS, title: `Cleared ${hours}h on ${row.identifier}` });
    } catch (error) {
      setToast({ type: TOAST_TYPE.ERROR, title: "Could not clear the hours", message: errorMessage(error, "") });
    }
  };
  const activitiesOf = (projectOfRow: string): TActivityOption[] => data?.activities?.[projectOfRow] ?? [];
  /** a row still waiting for its activity can't take hours yet */
  const needsActivity = (row: TRow) => !row.activity_id && activitiesOf(row.project_id).length > 0;

  const saveCell = async (row: TRow, day: string) => {
    const draftKey = cellKey(row, day);
    const raw = drafts[draftKey];
    if (raw === undefined) return;
    const minutes = parseDuration(raw);
    const current = row.entries[day]?.minutes ?? 0;
    if (minutes === null) {
      setToast({
        type: TOAST_TYPE.ERROR,
        title: "Not a valid time",
        message: 'Use hours like 1.5, 1:30 or "45m", up to 24.',
      });
      return;
    }
    if (minutes === current) {
      setDrafts(({ [draftKey]: _, ...rest }) => rest);
      return;
    }
    try {
      const next = await timesheetService.saveEntries(
        workspaceSlug,
        week,
        [{ issue_id: row.id, activity_id: row.activity_id, day, minutes }],
        projectId
      );
      await mutate(next, { revalidate: false });
      setDrafts(({ [draftKey]: _, ...rest }) => rest);
    } catch (error) {
      setToast({ type: TOAST_TYPE.ERROR, title: "Could not save the hours", message: errorMessage(error, "") });
    }
  };

  const changeStatus = async (action: "submit" | "withdraw") => {
    setBusy(true);
    try {
      const result = await timesheetService.setWeekStatus(workspaceSlug, week, action);
      await mutate();
      setToast({
        type: TOAST_TYPE.SUCCESS,
        title:
          action === "withdraw"
            ? "Week withdrawn; you can edit it again"
            : result.status === "approved"
              ? "Week submitted and approved"
              : "Week submitted; each work item's lead will approve its hours",
      });
    } catch (error) {
      setToast({ type: TOAST_TYPE.ERROR, title: "Could not update the week", message: errorMessage(error, "") });
    } finally {
      setBusy(false);
    }
  };

  // an item can come back for another activity; without activities it has one row
  const candidates = (data?.candidates ?? []).filter(
    (item) => activitiesOf(item.project_id).length > 0 || !rows.some((row) => row.id === item.id)
  );
  const setRowActivity = (row: TRow, activity: TActivityOption) =>
    setAdded((current) =>
      row.suggested
        ? [...current, { ...row, suggested: false, activity_id: activity.id, activity_name: activity.name }]
        : current.map((item) =>
            item === row ? { ...item, activity_id: activity.id, activity_name: activity.name } : item
          )
    );
  // the picker lists your work in play this week; typing searches all of yours, Done included, then the rest
  const options = candidates.map(toOption);
  const defaultOptions = candidates.filter((item) => item.mine && item.this_week).map(toOption);

  const status = data?.status ?? "draft";
  const today = todayIso();
  const days = data?.days ?? Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const person = memberId ? getUserDetails(memberId) : undefined;
  const showApproval = rows.some((row) => row.approval);
  const names = (ids: string[] | undefined) =>
    ids && ids.length ? ids.map((id) => getUserDetails(id)?.display_name ?? "a lead").join(" or ") : "a project admin";

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center overflow-hidden rounded-md border border-subtle">
          <button
            type="button"
            aria-label="Previous week"
            onClick={() => onWeekChange(addDays(week, -7))}
            className="px-1.5 py-1 hover:bg-layer-1"
          >
            <ChevronLeft className="size-4" />
          </button>
          <button
            type="button"
            onClick={() => onWeekChange(mondayOf(todayIso()))}
            className="border-x border-subtle px-2 py-1 text-caption-md-medium hover:bg-layer-1"
          >
            This week
          </button>
          <button
            type="button"
            aria-label="Next week"
            onClick={() => onWeekChange(addDays(week, 7))}
            className="px-1.5 py-1 hover:bg-layer-1"
          >
            <ChevronRight className="size-4" />
          </button>
        </div>
        <span className="text-body-sm-medium">{weekLabel(week)}</span>
        {person && <span className="text-body-sm-regular text-secondary">· {person.display_name}</span>}
        <span className={`rounded-sm px-1.5 py-0.5 text-caption-sm-medium ${STATUS_STYLE[status].className}`}>
          {STATUS_STYLE[status].label}
        </span>
        <span className="ml-auto text-body-sm-medium">{formatDuration(data?.total_minutes ?? 0)} logged</span>
        {!memberId && data && (status === "draft" || status === "rejected") && (
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            disabled={busy || (data.total_minutes ?? 0) === 0}
            onClick={() => void changeStatus("submit")}
          >
            Submit week
          </Button>
        )}
        {!memberId && status === "submitted" && (
          <Button variant="secondary" size="sm" loading={busy} onClick={() => void changeStatus("withdraw")}>
            Withdraw
          </Button>
        )}
      </div>

      {status === "rejected" && (
        <div className="border-danger-primary/30 rounded-md border bg-danger-primary/5 px-3 py-2 text-body-xs-regular">
          <span className="font-medium text-danger-primary">Some hours were sent back.</span>{" "}
          {data?.review_note || "Update the hours and submit again."} Approved work items stay approved unless you
          change their hours.
        </div>
      )}
      {status === "approved" && (
        <p className="text-body-xs-regular text-tertiary">
          Every work item is approved. The week can no longer be changed.
        </p>
      )}

      <div className="overflow-x-auto rounded-md border border-subtle">
        <table className="w-full min-w-[760px] border-collapse text-body-xs-regular">
          <thead>
            <tr className="bg-layer-1 text-caption-sm-medium text-tertiary">
              <th className="px-3 py-2 text-left font-medium">Work item</th>
              {days.map((day) => (
                <th
                  key={day}
                  className={`w-[76px] px-1 py-2 text-center font-medium ${day === today ? "text-accent-primary" : ""}`}
                >
                  {dayLabel(day)}
                </th>
              ))}
              <th className="w-[72px] px-2 py-2 text-right font-medium">Total</th>
              {showApproval && <th className="w-[120px] px-2 py-2 text-left font-medium">Approval</th>}
            </tr>
          </thead>
          <tbody>
            {isLoading && !data && (
              <tr>
                <td colSpan={showApproval ? 10 : 9} className="px-3 py-4 text-tertiary">
                  Loading…
                </td>
              </tr>
            )}
            {data && rows.length === 0 && (
              <tr>
                <td colSpan={showApproval ? 10 : 9} className="px-3 py-4 text-tertiary">
                  {readOnly ? "No hours logged this week." : "No hours yet. Add a work item below to start logging."}
                </td>
              </tr>
            )}
            {rows.map((row) => (
              <tr key={rowKey(row)} className="group border-t border-subtle">
                <td className="max-w-[320px] px-3 py-1.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setPeekIssue({ workspaceSlug, projectId: row.project_id, issueId: row.id, isArchived: false })
                      }
                      className="flex w-full min-w-0 items-center gap-1.5 text-left hover:underline"
                      title={row.name}
                    >
                      <span className="flex-shrink-0 text-tertiary">{row.identifier}</span>
                      <span className="truncate text-primary">{row.name}</span>
                    </button>
                    {!readOnly && !row.approval && (
                      <span className="flex flex-shrink-0 items-center gap-1">
                        {row.suggested && (
                          <span
                            className="text-11 text-tertiary"
                            title="You moved this work item along this week. Add hours or take it off."
                          >
                            suggested
                          </span>
                        )}
                        <button
                          type="button"
                          aria-label={`Take ${row.identifier} off the week`}
                          title={row.minutes > 0 ? "Clear its hours and take it off the week" : "Take it off the week"}
                          onClick={() => void removeRow(row)}
                          className={`rounded-sm p-0.5 text-tertiary hover:bg-layer-1 hover:text-primary ${
                            row.minutes > 0 ? "opacity-0 group-hover:opacity-100 focus:opacity-100" : ""
                          }`}
                        >
                          <X className="size-3" />
                        </button>
                      </span>
                    )}
                  </div>
                  <div className="flex min-w-0 items-center gap-2 text-caption-sm-regular text-tertiary">
                    {row.activity_name && !needsActivity(row) && (
                      <span className="flex-shrink-0 rounded-sm bg-layer-2 px-1 py-px text-secondary">
                        {row.activity_name}
                      </span>
                    )}
                    {!readOnly && !row.activity_id && activitiesOf(row.project_id).length > 0 && (
                      <CustomSelect
                        value={null}
                        onChange={(id: string) => {
                          const activity = activitiesOf(row.project_id).find((item) => item.id === id);
                          if (activity) setRowActivity(row, activity);
                        }}
                        label={<span className="text-accent-primary">Pick an activity</span>}
                        buttonClassName="border-none px-0 py-0"
                        maxHeight="md"
                      >
                        {activitiesOf(row.project_id)
                          .filter((item) => !rows.some((other) => other.id === row.id && other.activity_id === item.id))
                          .map((item) => (
                            <CustomSelect.Option key={item.id} value={item.id}>
                              {item.name}
                            </CustomSelect.Option>
                          ))}
                      </CustomSelect>
                    )}
                    {row.epic && (
                      <span className="flex min-w-0 items-center gap-1">
                        <Layers className="size-3 flex-shrink-0" />
                        <span className="truncate">{row.epic.name}</span>
                      </span>
                    )}
                  </div>
                </td>
                {days.map((day) => {
                  const k = cellKey(row, day);
                  const entry = row.entries[day];
                  const value = drafts[k] ?? formatHours(entry?.minutes);
                  const invalid = drafts[k] !== undefined && parseDuration(drafts[k]) === null;
                  return (
                    <td key={day} className={`px-1 py-1 ${isWeekendIso(day) ? "bg-layer-1/60" : ""}`}>
                      <input
                        aria-label={`Hours on ${row.identifier} for ${dayLabel(day)}`}
                        inputMode="decimal"
                        value={value}
                        disabled={readOnly || needsActivity(row)}
                        title={needsActivity(row) ? "Pick an activity first" : entry?.note || undefined}
                        placeholder={readOnly || needsActivity(row) ? "" : "–"}
                        onChange={(event) => setDrafts((current) => ({ ...current, [k]: event.target.value }))}
                        onBlur={() => void saveCell(row, day)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                          if (event.key === "Escape") setDrafts(({ [k]: _, ...rest }) => rest);
                        }}
                        className={`w-full rounded-sm border bg-transparent px-1.5 py-1 text-center outline-none disabled:cursor-default ${
                          invalid
                            ? "border-danger-primary"
                            : "border-transparent hover:border-subtle focus:border-accent-strong"
                        } ${entry?.note ? "underline decoration-dotted" : ""}`}
                      />
                    </td>
                  );
                })}
                <td className="px-2 py-1.5 text-right font-medium">{formatHours(row.minutes, "–")}</td>
                {showApproval && (
                  <td className="px-2 py-1.5">
                    {row.approval && (
                      <span
                        className={`rounded-sm px-1.5 py-0.5 text-caption-sm-medium ${ITEM_STATUS_STYLE[row.approval.status].className}`}
                        title={
                          row.approval.status === "submitted"
                            ? `Waiting for ${names(row.approvers)}`
                            : `${ITEM_STATUS_STYLE[row.approval.status].label} by ${
                                (row.approval.reviewed_by && getUserDetails(row.approval.reviewed_by)?.display_name) ??
                                "a reviewer"
                              }${row.approval.note ? `: ${row.approval.note}` : ""}`
                        }
                      >
                        {ITEM_STATUS_STYLE[row.approval.status].label}
                      </span>
                    )}
                    {row.approval?.status === "submitted" && (
                      <div className="truncate text-caption-sm-regular text-tertiary">{names(row.approvers)}</div>
                    )}
                    {row.approval?.status === "rejected" && row.approval.note && (
                      <div className="truncate text-caption-sm-regular text-danger-primary" title={row.approval.note}>
                        {row.approval.note}
                      </div>
                    )}
                  </td>
                )}
              </tr>
            ))}
            {!readOnly && (
              <tr className="border-t border-subtle">
                <td colSpan={showApproval ? 10 : 9} className="px-3 py-1.5">
                  <CustomSearchSelect
                    value={null}
                    onChange={(value: string) => {
                      const item = candidates.find((candidate) => candidate.id === value);
                      if (item)
                        setAdded((current) => [
                          ...current,
                          { ...item, activity_id: null, activity_name: null, entries: {}, minutes: 0 },
                        ]);
                    }}
                    options={options}
                    defaultOptions={defaultOptions}
                    defaultMessage="Nothing of yours in play this week. Type to search all your work items."
                    label={
                      <span className="flex items-center gap-1 text-accent-primary">
                        <Plus className="size-3.5" /> Add work item
                      </span>
                    }
                    noChevron
                    buttonClassName="border-none px-0"
                    maxHeight="md"
                  />
                </td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr className="border-t border-subtle bg-layer-1 text-caption-sm-medium">
              <td className="px-3 py-2 text-tertiary">Day total</td>
              {days.map((day) => {
                const minutes = data?.day_totals?.[day] ?? 0;
                return (
                  <td key={day} className={`px-1 py-2 text-center ${minutes > 10 * 60 ? "text-danger-primary" : ""}`}>
                    {formatHours(minutes, "–")}
                  </td>
                );
              })}
              <td className="px-2 py-2 text-right">{formatHours(data?.total_minutes ?? 0, "0")}</td>
              {showApproval && <td />}
            </tr>
          </tfoot>
        </table>
      </div>
      {!readOnly && (
        <p className="text-caption-sm-regular text-tertiary">
          Type hours as 1.5, 1:30 or 45m and press Enter or Tab to save. Clear a cell to remove it. Submit the week when
          it is complete; each work item's lead (or its epic's lead) then approves its hours.
        </p>
      )}
    </div>
  );
});
