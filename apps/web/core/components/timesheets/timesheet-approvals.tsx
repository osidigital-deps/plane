/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@plane/propel/button";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import { Avatar } from "@plane/ui";
import { getFileURL } from "@plane/utils";
// hooks
import { useMember } from "@/hooks/store/use-member";
// services
import { timesheetService } from "@/services/timesheet.service";
// local
import { addDays, mondayOf, todayIso, weekLabel } from "./timesheet-utils";
import { STATUS_STYLE, TimesheetWeekGrid } from "./week-grid";

type Props = { workspaceSlug: string; projectId: string };

/** Admins: who has submitted the week, approve or send back, and look at anyone's hours. */
export const TimesheetApprovals = observer(function TimesheetApprovals(props: Props) {
  const { workspaceSlug, projectId } = props;
  const { getUserDetails } = useMember();
  // default to last week: that is the one people have just finished
  const [week, setWeek] = useState(() => addDays(mondayOf(todayIso()), -7));
  const [viewing, setViewing] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const { data, mutate } = useSWR(`TIMESHEET_REVIEW_${projectId}_${week}`, () =>
    timesheetService.getReview(workspaceSlug, projectId, week)
  );

  const review = async (memberId: string, action: "approve" | "reject") => {
    if (action === "reject" && !notes[memberId]?.trim()) {
      setToast({ type: TOAST_TYPE.ERROR, title: "Add a note saying what to change before sending it back" });
      return;
    }
    setBusy(memberId);
    try {
      await timesheetService.review(workspaceSlug, projectId, week, memberId, action, notes[memberId]);
      await mutate();
      setToast({
        type: TOAST_TYPE.SUCCESS,
        title: `${getUserDetails(memberId)?.display_name ?? "Timesheet"}: ${action === "approve" ? "approved" : "sent back"}`,
      });
    } catch (error) {
      setToast({
        type: TOAST_TYPE.ERROR,
        title: "Could not update the timesheet",
        message: (error as { error?: string } | undefined)?.error,
      });
    } finally {
      setBusy(null);
    }
  };

  const waiting = (data?.people ?? []).filter((person) => person.status === "submitted").length;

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
          {waiting ? `${waiting} waiting for approval` : "Nothing waiting"}
        </span>
      </div>

      <div className="overflow-x-auto rounded-md border border-subtle">
        <table className="w-full min-w-[640px] text-body-xs-regular">
          <thead>
            <tr className="bg-layer-1 text-caption-sm-medium text-tertiary">
              <th className="px-3 py-2 text-left font-medium">Person</th>
              <th className="px-2 py-2 text-right font-medium">Hours</th>
              <th className="px-2 py-2 text-left font-medium">Status</th>
              <th className="px-2 py-2 text-left font-medium">Note</th>
              <th className="px-3 py-2 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {(data?.people ?? []).map((person) => {
              const member = getUserDetails(person.member_id);
              const canReview = person.status === "submitted" || person.status === "approved";
              return (
                <tr key={person.member_id} className="border-t border-subtle">
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      onClick={() => setViewing(viewing === person.member_id ? null : person.member_id)}
                      className="flex items-center gap-1.5 hover:underline"
                    >
                      <Avatar name={member?.display_name} src={getFileURL(member?.avatar_url ?? "")} size="sm" />
                      {member?.display_name ?? "Former member"}
                    </button>
                  </td>
                  <td className="px-2 py-2 text-right font-medium">{person.hours ? `${person.hours}h` : "–"}</td>
                  <td className="px-2 py-2">
                    <span
                      className={`rounded-sm px-1.5 py-0.5 text-caption-sm-medium ${STATUS_STYLE[person.status].className}`}
                    >
                      {STATUS_STYLE[person.status].label}
                    </span>
                  </td>
                  <td className="px-2 py-2">
                    {canReview ? (
                      <input
                        aria-label={`Note for ${member?.display_name ?? "this person"}`}
                        value={notes[person.member_id] ?? ""}
                        onChange={(event) =>
                          setNotes((current) => ({ ...current, [person.member_id]: event.target.value }))
                        }
                        placeholder={person.status === "approved" ? "Reason to send back" : "Optional note"}
                        className="w-full rounded-sm border border-subtle bg-transparent px-2 py-1 outline-none focus:border-accent-strong"
                      />
                    ) : (
                      <span className="text-tertiary">{person.review_note || "–"}</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex justify-end gap-1.5">
                      {person.status === "submitted" && (
                        <Button
                          size="sm"
                          variant="primary"
                          loading={busy === person.member_id}
                          onClick={() => void review(person.member_id, "approve")}
                        >
                          Approve
                        </Button>
                      )}
                      {canReview && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busy === person.member_id}
                          onClick={() => void review(person.member_id, "reject")}
                        >
                          Send back
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setViewing(viewing === person.member_id ? null : person.member_id)}
                      >
                        {viewing === person.member_id ? "Hide" : "View"}
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {data && data.people.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-4 text-tertiary">
                  No members in this project yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {viewing && (
        <div className="rounded-md border border-subtle p-3">
          <TimesheetWeekGrid
            workspaceSlug={workspaceSlug}
            projectId={projectId}
            memberId={viewing}
            week={week}
            onWeekChange={setWeek}
          />
        </div>
      )}
    </div>
  );
});
