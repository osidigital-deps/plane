/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { ChevronLeft, ChevronRight, Layers } from "lucide-react";
import { Button } from "@plane/propel/button";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import { Avatar } from "@plane/ui";
import { getFileURL } from "@plane/utils";
// hooks
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useMember } from "@/hooks/store/use-member";
// services
import type { TReviewItem } from "@/services/timesheet.service";
import { timesheetService } from "@/services/timesheet.service";
// local
import { addDays, formatHours, mondayOf, todayIso, weekLabel } from "./timesheet-utils";
import { ITEM_STATUS_STYLE, STATUS_STYLE, TimesheetWeekGrid } from "./week-grid";

type Props = { workspaceSlug: string; projectId?: string };

type TShow = "waiting" | "all";

const lineKey = (line: TReviewItem) => `${line.member_id}|${line.issue.id}`;

const shortDay = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", timeZone: "UTC" });

const errorMessage = (error: unknown) => (error as { error?: string } | undefined)?.error;

/**
 * Hours waiting for you: each line is one person's hours on one work item you lead (or lead its module).
 * Admins see every line and everyone's week.
 */
export const TimesheetApprovals = observer(function TimesheetApprovals(props: Props) {
  const { workspaceSlug, projectId } = props;
  const { getUserDetails } = useMember();
  const { setPeekIssue } = useIssueDetail();
  // default to last week: that is the one people have just finished
  const [week, setWeek] = useState(() => addDays(mondayOf(todayIso()), -7));
  const [show, setShow] = useState<TShow>("waiting");
  const [viewing, setViewing] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const { data, mutate } = useSWR(`TIMESHEET_REVIEW_${workspaceSlug}_${projectId ?? "all"}_${week}`, () =>
    timesheetService.getReview(workspaceSlug, week, projectId)
  );

  const name = (id: string) => getUserDetails(id)?.display_name ?? "Former member";
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const items = data?.items ?? [];
  const waiting = items.filter((line) => line.status === "submitted");
  const visible = show === "waiting" ? waiting : items;
  const byPerson = useMemo(() => {
    const groups = new Map<string, TReviewItem[]>();
    for (const line of visible) groups.set(line.member_id, [...(groups.get(line.member_id) ?? []), line]);
    return [...groups.entries()];
  }, [visible]);

  const review = async (
    memberId: string,
    action: "approve" | "reject",
    lines: TReviewItem[] | null,
    busyKey: string,
    note?: string
  ) => {
    if (action === "reject" && !note?.trim()) {
      setToast({ type: TOAST_TYPE.ERROR, title: "Add a note saying what to change before sending hours back" });
      return;
    }
    setBusy(busyKey);
    try {
      const result = await timesheetService.review(workspaceSlug, week, memberId, action, {
        issueIds: lines?.map((line) => line.issue.id),
        note,
      });
      await mutate();
      setToast({
        type: TOAST_TYPE.SUCCESS,
        title: `${name(memberId)}: ${result.reviewed} ${result.reviewed === 1 ? "work item" : "work items"} ${
          action === "approve" ? "approved" : "sent back"
        }`,
        message: result.status === "approved" ? "Their whole week is now approved." : undefined,
      });
    } catch (error) {
      setToast({ type: TOAST_TYPE.ERROR, title: "Could not update the hours", message: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center overflow-hidden rounded-md border border-subtle">
          <button
            type="button"
            aria-label="Previous week"
            onClick={() => setWeek(addDays(week, -7))}
            className="px-1.5 py-1 hover:bg-layer-1"
          >
            <ChevronLeft className="size-4" />
          </button>
          <button
            type="button"
            aria-label="Next week"
            onClick={() => setWeek(addDays(week, 7))}
            className="border-l border-subtle px-1.5 py-1 hover:bg-layer-1"
          >
            <ChevronRight className="size-4" />
          </button>
        </div>
        <span className="text-body-sm-medium">{weekLabel(week)}</span>
        <span className="text-caption-md-regular text-tertiary">
          {waiting.length
            ? `${waiting.length} ${waiting.length === 1 ? "work item" : "work items"} waiting for you`
            : "Nothing waiting for you this week"}
        </span>
        <div className="ml-auto flex overflow-hidden rounded-md border border-subtle" role="group" aria-label="Show">
          {(["waiting", "all"] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={show === option}
              onClick={() => setShow(option)}
              className={`px-2 py-1 text-caption-md-medium ${
                show === option ? "bg-layer-1 text-primary" : "text-secondary hover:bg-layer-1"
              }`}
            >
              {option === "waiting" ? "Waiting" : "All"}
            </button>
          ))}
        </div>
      </div>

      {data && data.waiting_elsewhere.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-caption-md-regular text-secondary">
          <span>Also waiting for you:</span>
          {data.waiting_elsewhere.map((other) => (
            <button
              key={other.week_start}
              type="button"
              onClick={() => setWeek(other.week_start)}
              className="rounded-sm bg-accent-primary/10 px-1.5 py-0.5 text-caption-sm-medium text-accent-primary hover:underline"
            >
              {weekLabel(other.week_start)} ({other.items})
            </button>
          ))}
        </div>
      )}

      {data && byPerson.length === 0 && (
        <p className="rounded-md border border-dashed border-subtle px-3 py-6 text-center text-body-sm-regular text-tertiary">
          {show === "waiting"
            ? "No hours waiting for your approval this week. You approve hours on work items you lead, or that are in a module you lead."
            : "No submitted hours on work items you review this week."}
        </p>
      )}

      {byPerson.map(([memberId, lines]) => {
        const member = getUserDetails(memberId);
        const pending = lines.filter((line) => line.status === "submitted");
        const total = lines.reduce((sum, line) => sum + line.minutes, 0);
        return (
          <section key={memberId} className="overflow-x-auto rounded-md border border-subtle">
            <div className="flex items-center gap-2 bg-layer-1 px-3 py-2">
              <Avatar name={member?.display_name} src={getFileURL(member?.avatar_url ?? "")} size="sm" />
              <span className="text-body-sm-medium">{name(memberId)}</span>
              <span className="text-caption-md-regular text-tertiary">{formatHours(total, "0")}h</span>
              <div className="ml-auto flex gap-1.5">
                {pending.length > 1 && (
                  <Button
                    size="sm"
                    variant="primary"
                    loading={busy === memberId}
                    onClick={() => void review(memberId, "approve", pending, memberId)}
                  >
                    Approve all {pending.length}
                  </Button>
                )}
                {data?.is_admin && (
                  <Button size="sm" variant="ghost" onClick={() => setViewing(viewing === memberId ? null : memberId)}>
                    {viewing === memberId ? "Hide week" : "Whole week"}
                  </Button>
                )}
              </div>
            </div>
            <table className="w-full min-w-[880px] text-body-xs-regular">
              <thead>
                <tr className="text-caption-sm-medium text-tertiary">
                  <th className="px-3 py-1.5 text-left font-medium">Work item</th>
                  {days.map((day) => (
                    <th key={day} className="w-[52px] px-1 py-1.5 text-center font-medium">
                      {shortDay(day)}
                    </th>
                  ))}
                  <th className="w-[56px] px-2 py-1.5 text-right font-medium">Total</th>
                  <th className="w-[96px] px-2 py-1.5 text-left font-medium">Status</th>
                  <th className="px-2 py-1.5 text-left font-medium">Note</th>
                  <th className="px-3 py-1.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => {
                  const key = lineKey(line);
                  const changed = line.status === "approved" && line.approved_minutes !== line.minutes;
                  return (
                    <tr key={key} className="border-t border-subtle align-top">
                      <td className="max-w-[300px] px-3 py-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setPeekIssue({
                              workspaceSlug,
                              projectId: line.project_id,
                              issueId: line.issue.id,
                              isArchived: false,
                            })
                          }
                          className="flex w-full min-w-0 items-center gap-1.5 text-left hover:underline"
                          title={line.issue.name}
                        >
                          <span className="flex-shrink-0 text-tertiary">{line.issue.identifier}</span>
                          <span className="truncate">{line.issue.name}</span>
                        </button>
                        {line.epic && (
                          <span className="flex items-center gap-1 text-caption-sm-regular text-tertiary">
                            <Layers className="size-3" />
                            <span className="truncate">{line.epic.name}</span>
                          </span>
                        )}
                        {line.activities.some((item) => item.name) && (
                          <span className="block truncate text-caption-sm-regular text-secondary">
                            {line.activities
                              .map((item) => `${item.name ?? "No activity"} ${formatHours(item.minutes, "0")}h`)
                              .join(" · ")}
                          </span>
                        )}
                        <span className="text-caption-sm-regular text-tertiary">
                          Approver: {line.approvers.length ? line.approvers.map(name).join(" or ") : "project admins"}
                        </span>
                      </td>
                      {days.map((day) => (
                        <td key={day} className="px-1 py-1.5 text-center" title={line.entries[day]?.note || undefined}>
                          <span className={line.entries[day]?.note ? "underline decoration-dotted" : ""}>
                            {formatHours(line.entries[day]?.minutes, "–")}
                          </span>
                        </td>
                      ))}
                      <td className="px-2 py-1.5 text-right font-medium">{formatHours(line.minutes, "–")}</td>
                      <td className="px-2 py-1.5">
                        <span
                          className={`rounded-sm px-1.5 py-0.5 text-caption-sm-medium ${ITEM_STATUS_STYLE[line.status].className}`}
                        >
                          {ITEM_STATUS_STYLE[line.status].label}
                        </span>
                        {line.status !== "submitted" && line.reviewed_by && (
                          <div className="text-caption-sm-regular text-tertiary">by {name(line.reviewed_by)}</div>
                        )}
                        {changed && (
                          <div className="text-caption-sm-regular text-danger-primary">hours changed since</div>
                        )}
                      </td>
                      <td className="px-2 py-1.5">
                        {line.status === "rejected" ? (
                          <span className="text-tertiary">{line.note || "–"}</span>
                        ) : (
                          <input
                            aria-label={`Note for ${line.issue.identifier}`}
                            value={notes[key] ?? ""}
                            onChange={(event) => setNotes((current) => ({ ...current, [key]: event.target.value }))}
                            placeholder={
                              line.status === "approved" ? "Reason to send back" : "Note (needed to send back)"
                            }
                            className="w-full rounded-sm border border-subtle bg-transparent px-2 py-1 outline-none focus:border-accent-strong"
                          />
                        )}
                      </td>
                      <td className="px-3 py-1.5">
                        <div className="flex justify-end gap-1.5">
                          {line.status !== "approved" && (
                            <Button
                              size="sm"
                              variant="primary"
                              loading={busy === key}
                              onClick={() => void review(line.member_id, "approve", [line], key, notes[key])}
                            >
                              Approve
                            </Button>
                          )}
                          {line.status !== "rejected" && (
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={busy === key}
                              onClick={() => void review(line.member_id, "reject", [line], key, notes[key])}
                            >
                              Send back
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {viewing === memberId && (
              <div className="border-t border-subtle p-3">
                <TimesheetWeekGrid
                  workspaceSlug={workspaceSlug}
                  projectId={projectId}
                  memberId={memberId}
                  week={week}
                  onWeekChange={setWeek}
                />
              </div>
            )}
          </section>
        );
      })}

      {data?.is_admin && data.people.length > 0 && (
        <section className="rounded-md border border-subtle">
          <h4 className="border-b border-subtle bg-layer-1 px-3 py-2 text-body-sm-medium">Everyone's week</h4>
          <table className="w-full text-body-xs-regular">
            <tbody>
              {data.people.map((row) => {
                const member = getUserDetails(row.member_id);
                return (
                  <tr key={row.member_id} className="border-t border-subtle first:border-t-0">
                    <td className="px-3 py-1.5">
                      <span className="flex items-center gap-1.5">
                        <Avatar name={member?.display_name} src={getFileURL(member?.avatar_url ?? "")} size="sm" />
                        {name(row.member_id)}
                      </span>
                    </td>
                    <td className="px-2 py-1.5 text-right font-medium">{row.hours ? `${row.hours}h` : "–"}</td>
                    <td className="px-2 py-1.5">
                      <span
                        className={`rounded-sm px-1.5 py-0.5 text-caption-sm-medium ${STATUS_STYLE[row.status].className}`}
                      >
                        {STATUS_STYLE[row.status].label}
                      </span>
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setViewing(viewing === row.member_id ? null : row.member_id)}
                      >
                        {viewing === row.member_id ? "Hide" : "View"}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {viewing && !byPerson.some(([memberId]) => memberId === viewing) && (
            <div className="border-t border-subtle p-3">
              <TimesheetWeekGrid
                workspaceSlug={workspaceSlug}
                projectId={projectId}
                memberId={viewing}
                week={week}
                onWeekChange={setWeek}
              />
            </div>
          )}
        </section>
      )}
    </div>
  );
});
