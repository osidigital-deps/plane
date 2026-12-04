/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import { CirclePause, CirclePlay } from "lucide-react";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import type { ISearchIssueResponse, TIssue } from "@plane/types";
// components
import { ExistingIssuesListModal } from "@/components/core/modals/existing-issues-list-modal";
// hooks
import { useProjectState } from "@/hooks/store/use-project-state";
// services
import { IssueService } from "@/services/issue/issue.service";
import { teamMetricsService } from "@/services/issue/team-metrics.service";

export const ON_HOLD_STATE_NAME = "On hold";

const issueService = new IssueService();

export const isOnHoldStateName = (name: string | undefined | null) =>
  (name ?? "").trim().toLowerCase() === ON_HOLD_STATE_NAME.toLowerCase();

type Props = {
  workspaceSlug: string;
  projectId: string;
  issue: TIssue;
  disabled?: boolean;
  /** called after the work item moved, so the caller can refetch it */
  onChange: () => Promise<void> | void;
};

/**
 * "Put on hold" / "Resume" for a work item. Putting it on hold asks which work item pushed it
 * aside; the time it spends on hold does not count as delay in team metrics.
 */
export const HoldControl = observer(function HoldControl(props: Props) {
  const { workspaceSlug, projectId, issue, disabled, onChange } = props;
  const { getStateById } = useProjectState();
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [heldFor, setHeldFor] = useState<{ id: string; label: string } | null>(null);

  const state = getStateById(issue.state_id);
  const onHold = isOnHoldStateName(state?.name);

  useEffect(() => {
    let cancelled = false;
    if (!onHold || !issue.held_for_id) {
      setHeldFor(null);
      return;
    }
    const load = async () => {
      try {
        const other = await issueService.retrieve(workspaceSlug, issue.project_id ?? projectId, issue.held_for_id!);
        if (!cancelled) setHeldFor({ id: other.id, label: `#${other.sequence_id} ${other.name}` });
      } catch {
        // the other work item may be in another project; show the link without a name
        if (!cancelled) setHeldFor({ id: issue.held_for_id ?? "", label: "another work item" });
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [onHold, issue.held_for_id, issue.project_id, projectId, workspaceSlug]);

  const run = async (action: () => Promise<unknown>, success: string) => {
    setIsBusy(true);
    try {
      await action();
      await onChange();
      setToast({ type: TOAST_TYPE.SUCCESS, title: success });
    } catch (error) {
      const message = (error as { error?: string } | undefined)?.error ?? "Please try again.";
      setToast({ type: TOAST_TYPE.ERROR, title: "Could not update the hold", message });
    } finally {
      setIsBusy(false);
    }
  };

  const hold = (heldForId?: string) =>
    run(() => teamMetricsService.hold(workspaceSlug, projectId, issue.id, heldForId), "Work item put on hold");

  const resume = () => run(() => teamMetricsService.resume(workspaceSlug, projectId, issue.id), "Work item resumed");

  const handlePicked = async (picked: ISearchIssueResponse[]) => {
    setIsPickerOpen(false);
    await hold(picked[0]?.id);
  };

  if (onHold) {
    return (
      <div className="flex w-full flex-col gap-1 px-2 py-1 text-body-xs-regular">
        <span className="text-secondary">
          {heldFor ? (
            <>
              Paused for <span className="font-medium text-primary">{heldFor.label}</span>
            </>
          ) : (
            "Paused. Time on hold is not counted as delay."
          )}
        </span>
        <button
          type="button"
          disabled={disabled || isBusy}
          onClick={resume}
          className="flex w-fit items-center gap-1 rounded-sm border border-subtle px-2 py-0.5 hover:bg-layer-1 disabled:opacity-60"
        >
          <CirclePlay className="size-3.5" />
          Resume
        </button>
      </div>
    );
  }

  return (
    <>
      <ExistingIssuesListModal
        workspaceSlug={workspaceSlug}
        projectId={projectId}
        isOpen={isPickerOpen}
        handleClose={() => setIsPickerOpen(false)}
        searchParams={{ issue_relation: true, issue_id: issue.id }}
        handleOnSubmit={handlePicked}
        workspaceLevelToggle
      />
      <div className="flex w-full flex-wrap items-center gap-2 px-2 py-1 text-body-xs-regular">
        <button
          type="button"
          disabled={disabled || isBusy}
          onClick={() => setIsPickerOpen(true)}
          className="flex items-center gap-1 rounded-sm border border-subtle px-2 py-0.5 hover:bg-layer-1 disabled:opacity-60"
          title="Pick the work item that took priority over this one"
        >
          <CirclePause className="size-3.5" />
          Put on hold for…
        </button>
        <button
          type="button"
          disabled={disabled || isBusy}
          onClick={() => hold()}
          className="text-secondary underline-offset-2 hover:underline disabled:opacity-60"
        >
          hold without a reason
        </button>
      </div>
    </>
  );
});
