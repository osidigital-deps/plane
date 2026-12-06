/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { Timer } from "lucide-react";
import { Button } from "@plane/propel/button";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import { CustomSelect, EModalPosition, EModalWidth, ModalCore } from "@plane/ui";
import { renderFormattedDate } from "@plane/utils";
// hooks
import { useMember } from "@/hooks/store/use-member";
// services
import { timesheetService } from "@/services/timesheet.service";
// local
import { formatDuration, parseDuration, todayIso } from "./timesheet-utils";

type ModalProps = {
  workspaceSlug: string;
  projectId: string;
  issueId: string;
  isOpen: boolean;
  onClose: () => void;
  /** the work item, named in the heading when logging from outside it (the planner) */
  title?: string;
};

/** Log time on a work item: day, time spent, activity and a note; it lands on the person's timesheet. */
export const LogTimeModal = observer(function LogTimeModal(props: ModalProps) {
  const { workspaceSlug, projectId, issueId, isOpen, onClose, title } = props;
  const { getUserDetails } = useMember();
  const { data, mutate } = useSWR(isOpen ? `ISSUE_WORK_LOGS_${issueId}` : null, () =>
    timesheetService.getWorkLogs(workspaceSlug, projectId, issueId)
  );
  const [day, setDay] = useState(todayIso());
  useEffect(() => {
    if (isOpen) setDay(todayIso());
  }, [isOpen]);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [activityId, setActivityId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const minutes = parseDuration(amount);
  const activities = data?.activities ?? [];
  const activity = activities.find((item) => item.id === activityId);
  const valid =
    minutes !== null && minutes > 0 && !!day && day <= todayIso() && (activities.length === 0 || !!activity);

  const save = async () => {
    if (!valid || minutes === null) return;
    setSaving(true);
    try {
      const next = await timesheetService.logTime(workspaceSlug, projectId, issueId, {
        day,
        minutes,
        note,
        activity_id: activity?.id ?? null,
      });
      await mutate(next, { revalidate: false });
      setToast({
        type: TOAST_TYPE.SUCCESS,
        title: `Logged ${formatDuration(minutes)}${activity ? ` of ${activity.name}` : ""} on ${renderFormattedDate(day)}`,
      });
      onClose();
      setAmount("");
      setNote("");
    } catch (error) {
      setToast({
        type: TOAST_TYPE.ERROR,
        title: "Could not log the time",
        message: (error as { error?: string } | undefined)?.error,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalCore isOpen={isOpen} handleClose={onClose} position={EModalPosition.CENTER} width={EModalWidth.MD}>
      <form
        className="flex flex-col gap-3 px-5 py-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Timer className="size-4 flex-shrink-0 text-secondary" />
          <h3 className="text-16 font-medium">Log time</h3>
          {title && <span className="truncate text-13 text-tertiary">{title}</span>}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="log-time-day" className="text-11 font-medium text-tertiary">
              Day
            </label>
            <input
              id="log-time-day"
              type="date"
              value={day}
              max={todayIso()}
              onChange={(event) => setDay(event.target.value)}
              className="rounded-md border-[0.5px] border-subtle bg-surface-1 px-2 py-1.5 text-13 outline-none focus:border-accent-strong"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="log-time-amount" className="text-11 font-medium text-tertiary">
              Time spent
            </label>
            <input
              id="log-time-amount"
              inputMode="decimal"
              value={amount}
              placeholder="1.5, 1:30 or 45m"
              onChange={(event) => setAmount(event.target.value)}
              className={`rounded-md border-[0.5px] bg-surface-1 px-2 py-1.5 text-13 outline-none focus:border-accent-strong ${
                amount && minutes === null ? "border-danger-primary" : "border-subtle"
              }`}
            />
          </div>
        </div>
        {activities.length > 0 && (
          <div className="flex flex-col gap-1">
            <span className="text-11 font-medium text-tertiary">Activity</span>
            <CustomSelect
              value={activityId}
              onChange={(value: string) => setActivityId(value)}
              label={
                <span className={activity ? "text-13" : "text-13 text-placeholder"}>
                  {activity?.name ?? "What part of the work was this?"}
                </span>
              }
              buttonClassName="w-full justify-between rounded-md border-[0.5px] border-subtle bg-surface-1 px-2 py-1.5"
              className="w-full"
              maxHeight="md"
            >
              {activities.map((item) => (
                <CustomSelect.Option key={item.id} value={item.id}>
                  {item.name}
                </CustomSelect.Option>
              ))}
            </CustomSelect>
          </div>
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor="log-time-note" className="text-11 font-medium text-tertiary">
            What did you work on? (optional)
          </label>
          <textarea
            id="log-time-note"
            rows={2}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            className="rounded-md border-[0.5px] border-subtle bg-surface-1 px-2 py-1.5 text-13 outline-none focus:border-accent-strong"
          />
        </div>
        {data && data.by_activity.some((row) => row.activity) && (
          <div className="rounded-md bg-layer-1 px-3 py-2 text-12">
            <div className="mb-1 text-11 font-medium text-tertiary">By activity</div>
            {data.by_activity.slice(0, 6).map((row) => (
              <div key={row.activity ?? "none"} className="flex justify-between">
                <span className={row.activity ? "" : "text-tertiary"}>{row.activity ?? "No activity"}</span>
                <span className="font-medium">{formatDuration(row.minutes)}</span>
              </div>
            ))}
          </div>
        )}
        {data && data.by_member.length > 0 && (
          <div className="rounded-md bg-layer-1 px-3 py-2 text-12">
            <div className="mb-1 text-11 font-medium text-tertiary">Logged on this work item</div>
            {data.by_member.slice(0, 5).map((row) => (
              <div key={row.member_id} className="flex justify-between">
                <span>{getUserDetails(row.member_id)?.display_name ?? "Former member"}</span>
                <span className="font-medium">{formatDuration(row.minutes)}</span>
              </div>
            ))}
          </div>
        )}
        <p className="text-11 text-tertiary">
          This adds to your timesheet for that week. A week that is already submitted can't take more time.
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="lg" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" size="lg" type="submit" loading={saving} disabled={!valid || saving}>
            Log {minutes ? formatDuration(minutes) : "time"}
          </Button>
        </div>
      </form>
    </ModalCore>
  );
});

type Props = { workspaceSlug: string; projectId: string; issueId: string; disabled?: boolean };

/** Total time logged on a work item (its sub-items too) and a quick way to log more. */
export const IssueTimeLog = observer(function IssueTimeLog(props: Props) {
  const { workspaceSlug, projectId, issueId, disabled = false } = props;
  const { data } = useSWR(`ISSUE_WORK_LOGS_${issueId}`, () =>
    timesheetService.getWorkLogs(workspaceSlug, projectId, issueId)
  );
  const [isOpen, setIsOpen] = useState(false);
  const total = data?.total_minutes ?? 0;

  return (
    <>
      <div className="flex w-full items-center gap-2 px-2 text-body-xs-regular">
        <span className={total ? "text-primary" : "text-placeholder"}>
          {total ? formatDuration(total) : "None yet"}
          {data?.sub_item_minutes ? (
            <span className="text-tertiary"> · {formatDuration(data.sub_item_minutes)} on sub-items</span>
          ) : null}
        </span>
        {!disabled && (
          <button
            type="button"
            onClick={() => setIsOpen(true)}
            className="ml-auto rounded-sm px-1.5 py-0.5 text-caption-sm-medium text-accent-primary hover:bg-layer-1"
          >
            Log time
          </button>
        )}
      </div>
      <LogTimeModal
        workspaceSlug={workspaceSlug}
        projectId={projectId}
        issueId={issueId}
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
      />
    </>
  );
});
