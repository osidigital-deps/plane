/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import { Eye, Plus, X } from "lucide-react";
import { Button } from "@plane/propel/button";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import { CustomSelect } from "@plane/ui";
// hooks
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
// services
import { IssueService } from "@/services/issue/issue.service";
import type { TWorkloadProject } from "@/services/workload.service";
// local
import type { TWorkloadItem } from "./workload-utils";

const issueService = new IssueService();

const shortDate = (iso: string | null) =>
  iso
    ? new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" })
    : "–";

type Props = {
  workspaceSlug: string;
  memberId: string;
  memberName: string;
  /** "Week of 7 Dec 2026", or what the undated list is */
  title: string;
  doing: TWorkloadItem[];
  leading: TWorkloadItem[];
  projects: TWorkloadProject[];
  /** the start day for a task added here; null for the undated list (added without dates) */
  defaultStart: string | null;
  today: string;
  onClose: () => void;
  /** reload the heat map after a change */
  onChanged: () => Promise<unknown>;
  /** shown as a phone's bottom sheet: bigger rows to tap, details under the name */
  sheet?: boolean;
};

/**
 * What a person has on in one column, as a checklist: tick an item to mark it done, open it, or add a new task
 * for them starting that day. Items they lead but don't do themselves are listed apart.
 */
export const WorkloadPanel = observer(function WorkloadPanel(props: Props) {
  const { workspaceSlug, memberId, memberName, title, doing, leading, projects, defaultStart, today, sheet } = props;
  const { setPeekIssue } = useIssueDetail();
  // ticked this session: kept on the list, struck through, though the heat map no longer counts them
  const [ticked, setTicked] = useState<Record<string, TWorkloadItem>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const theirProjects = projects.filter((project) => project.member_ids.includes(memberId));
  const [projectId, setProjectId] = useState<string | undefined>(() => {
    const usual = new Set([...doing, ...leading].map((item) => item.project_id));
    return theirProjects.find((project) => usual.has(project.id))?.id ?? theirProjects[0]?.id;
  });
  const [name, setName] = useState("");
  const [day, setDay] = useState(defaultStart ?? "");
  const [adding, setAdding] = useState(false);

  const tick = async (item: TWorkloadItem) => {
    const done = projects.find((project) => project.id === item.project_id)?.done_state_id;
    if (!done) {
      setToast({ type: TOAST_TYPE.ERROR, title: "This project has no done state to move it to" });
      return;
    }
    setBusyId(item.id);
    try {
      await issueService.patchIssue(workspaceSlug, item.project_id, item.id, { state_id: done });
      setTicked((current) => ({ ...current, [item.id]: item }));
      await props.onChanged();
    } catch (error) {
      setToast({
        type: TOAST_TYPE.ERROR,
        title: "Could not mark it done",
        message: (error as { error?: string } | undefined)?.error,
      });
    } finally {
      setBusyId(null);
    }
  };

  const add = async () => {
    const text = name.trim();
    if (!text || !projectId) return;
    setAdding(true);
    try {
      await issueService.createIssue(workspaceSlug, projectId, {
        name: text,
        assignee_ids: [memberId],
        ...(day ? { start_date: day, target_date: day } : {}),
      });
      setName("");
      await props.onChanged();
      setToast({ type: TOAST_TYPE.SUCCESS, title: `Added for ${memberName}${day ? ` on ${shortDate(day)}` : ""}` });
    } catch (error) {
      setToast({
        type: TOAST_TYPE.ERROR,
        title: "Could not add the task",
        message: (error as { error?: string } | undefined)?.error,
      });
    } finally {
      setAdding(false);
    }
  };

  const doingIds = new Set(doing.map((item) => item.id));
  const doneHere = Object.values(ticked).filter((item) => !doingIds.has(item.id) && item.lead_id !== memberId);
  const doneLed = Object.values(ticked).filter((item) => !doingIds.has(item.id) && item.lead_id === memberId);
  const leadingIds = new Set(leading.map((item) => item.id));

  const row = (item: TWorkloadItem, isDone: boolean) => {
    const overdue = !isDone && !!item.target_date && item.target_date < today;
    const when = item.completed_on ? (
      // finished: when it was done, green when on or before the due date, red when after
      <span
        className={
          item.target_date && item.completed_on > item.target_date ? "text-danger-primary" : "text-success-primary"
        }
        title={item.target_date ? `Due ${shortDate(item.target_date)}` : undefined}
      >
        done {shortDate(item.completed_on)}
      </span>
    ) : (
      <>
        {shortDate(item.start_date)} →{" "}
        <span className={overdue ? "text-danger-primary" : ""}>{shortDate(item.target_date)}</span>
      </>
    );
    const checkbox = (
      <input
        type="checkbox"
        checked={isDone}
        aria-label={isDone ? `${item.identifier} is done` : `Mark ${item.identifier} done`}
        disabled={isDone || busyId === item.id}
        onChange={() => void tick(item)}
        className={`${sheet ? "mt-0.5 size-5" : "size-4"} flex-shrink-0 cursor-pointer accent-[var(--color-success-primary,#16a34a)] disabled:cursor-default ${
          busyId === item.id ? "animate-pulse" : ""
        }`}
      />
    );
    const open = () => setPeekIssue({ workspaceSlug, projectId: item.project_id, issueId: item.id, isArchived: false });
    if (sheet)
      return (
        <li key={item.id} className="flex items-start gap-3 px-4 py-2.5 active:bg-layer-1">
          {checkbox}
          <button type="button" onClick={open} className="min-w-0 flex-1 text-left">
            <span
              className={`line-clamp-2 text-body-sm-regular ${isDone ? "text-tertiary line-through" : "text-primary"}`}
            >
              <span className="text-tertiary">{item.identifier}</span> {item.name}
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-caption-sm-regular text-tertiary">
              {!isDone && (
                <span className="flex items-center gap-1">
                  <span className="size-2 rounded-full" style={{ backgroundColor: item.state.color }} />
                  {item.state.name}
                </span>
              )}
              <span>{when}</span>
            </span>
          </button>
        </li>
      );
    return (
      <li key={item.id} className="group flex items-center gap-2 px-3 py-1 text-body-xs-regular hover:bg-layer-1">
        {checkbox}
        <button
          type="button"
          onClick={open}
          className={`flex min-w-0 flex-1 items-center gap-1.5 text-left hover:underline ${
            isDone ? "text-tertiary line-through" : ""
          }`}
        >
          <span className="flex-shrink-0 text-tertiary">{item.identifier}</span>
          <span className="truncate text-primary">{item.name}</span>
        </button>
        {!isDone && (
          <span className="flex flex-shrink-0 items-center gap-1.5 text-tertiary">
            <span className="size-2 rounded-full" style={{ backgroundColor: item.state.color }} />
            {item.state.name}
          </span>
        )}
        <span className="w-28 flex-shrink-0 text-right whitespace-nowrap text-tertiary">{when}</span>
      </li>
    );
  };

  return (
    <section
      className={
        sheet
          ? "flex min-h-0 flex-1 flex-col overflow-hidden"
          : "flex max-h-[42%] flex-col overflow-hidden rounded-md border border-subtle"
      }
    >
      <div
        className={`flex items-center gap-2 border-b border-subtle ${sheet ? "flex-wrap px-4 py-2.5" : "bg-layer-1 px-3 py-2"}`}
      >
        <span className="text-body-sm-medium">{memberName}</span>
        <span className={`text-caption-md-regular text-tertiary ${sheet ? "order-last w-full" : ""}`}>
          {title} · doing {doing.filter((item) => !item.completed_on && !ticked[item.id]).length}
          {leading.length ? ` · leading ${leading.length}` : ""}
        </span>
        <button
          type="button"
          aria-label="Close"
          onClick={props.onClose}
          className={`ml-auto rounded-sm hover:bg-layer-2 ${sheet ? "-mr-1 p-2" : "p-0.5"}`}
        >
          <X className={sheet ? "size-5" : "size-4"} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <h4 className="px-3 pt-2 pb-1 text-caption-sm-medium text-secondary">Doing</h4>
        {doing.length + doneHere.length === 0 ? (
          <p className="px-3 pb-2 text-body-xs-regular text-tertiary">Nothing assigned for this period.</p>
        ) : (
          <ul>
            {doing.map((item) => row(item, !!ticked[item.id] || !!item.completed_on))}
            {doneHere.map((item) => row(item, true))}
          </ul>
        )}

        {leading.length + doneLed.length > 0 && (
          <>
            <h4 className="flex items-center gap-1 px-3 pt-3 pb-1 text-caption-sm-medium text-secondary">
              <Eye className="size-3.5" /> Leading
              <span className="font-normal text-tertiary">· overseeing, done by others</span>
            </h4>
            <ul>
              {leading.map((item) => row(item, !!ticked[item.id]))}
              {doneLed.filter((item) => !leadingIds.has(item.id)).map((item) => row(item, true))}
            </ul>
          </>
        )}
      </div>

      <form
        className={`flex flex-wrap items-center gap-2 border-t border-subtle ${sheet ? "px-4 py-3" : "px-3 py-2"}`}
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <Plus className="size-3.5 flex-shrink-0 text-tertiary" />
        <input
          aria-label={`New task for ${memberName}`}
          value={name}
          maxLength={255}
          placeholder={`Add a task for ${memberName}`}
          onChange={(event) => setName(event.target.value)}
          className={
            sheet
              ? // 16px, so the phone doesn't zoom in when it gets focus
                "min-w-0 flex-1 basis-[calc(100%-2rem)] rounded-md border border-subtle bg-transparent px-2 py-1.5 text-[16px] outline-none placeholder:text-placeholder"
              : "min-w-[200px] flex-1 bg-transparent text-body-xs-regular outline-none placeholder:text-placeholder"
          }
        />
        {theirProjects.length > 1 && (
          <CustomSelect
            value={projectId}
            onChange={(value: string) => setProjectId(value)}
            label={
              <span className="text-caption-sm-medium">
                {theirProjects.find((project) => project.id === projectId)?.name ?? "Project"}
              </span>
            }
            buttonClassName="rounded-md border border-subtle px-2 py-0.5"
            maxHeight="md"
          >
            {theirProjects.map((project) => (
              <CustomSelect.Option key={project.id} value={project.id}>
                {project.name}
              </CustomSelect.Option>
            ))}
          </CustomSelect>
        )}
        <input
          type="date"
          aria-label="Start and due date"
          value={day}
          onChange={(event) => setDay(event.target.value)}
          className={`rounded-md border border-subtle bg-transparent text-caption-sm-regular ${sheet ? "px-2 py-1.5 text-[16px]" : "px-1.5 py-0.5"}`}
        />
        <Button
          size="sm"
          variant="primary"
          type="submit"
          loading={adding}
          disabled={!name.trim() || !projectId || adding}
        >
          Add
        </Button>
        {theirProjects.length === 0 && (
          <span className="w-full text-caption-sm-regular text-tertiary">
            {memberName} isn&apos;t a member of any project shown here.
          </span>
        )}
      </form>
    </section>
  );
});
