/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import { Link } from "react-router";
// hooks
import { useMember } from "@/hooks/store/use-member";
import { useUserPermissions } from "@/hooks/store/user";
// local
import { TimesheetActivities } from "./timesheet-activities";
import { TimesheetApprovals } from "./timesheet-approvals";
import { TimesheetReport } from "./timesheet-report";
import { mondayOf, todayIso } from "./timesheet-utils";
import { TimesheetWeekGrid } from "./week-grid";

type TTab = "week" | "reports" | "approvals" | "activities";

/** Without a project this is the workspace timesheet; with one, the same views narrowed to that project. */
type Props = { workspaceSlug: string; projectId?: string };

export const TimesheetsRoot = observer(function TimesheetsRoot(props: Props) {
  const { workspaceSlug, projectId } = props;
  const {
    project: { fetchProjectMembers, getProjectMemberIds },
  } = useMember();
  const { getProjectRoleByWorkspaceSlugAndProjectId, getWorkspaceRoleByWorkspaceSlug } = useUserPermissions();
  const isWorkspaceAdmin = (getWorkspaceRoleByWorkspaceSlug(workspaceSlug) ?? 0) >= 20;
  const isProjectAdmin = projectId
    ? isWorkspaceAdmin || (getProjectRoleByWorkspaceSlugAndProjectId(workspaceSlug, projectId) ?? 0) >= 20
    : false;
  const [tab, setTab] = useState<TTab>("week");
  const [week, setWeek] = useState(() => mondayOf(todayIso()));

  useEffect(() => {
    if (projectId && !getProjectMemberIds(projectId, false)) void fetchProjectMembers(workspaceSlug, projectId);
  }, [workspaceSlug, projectId, getProjectMemberIds, fetchProjectMembers]);

  const seesEveryone = projectId ? isProjectAdmin : isWorkspaceAdmin;
  const tabs: { key: TTab; label: string }[] = [
    { key: "week", label: "My week" },
    { key: "reports", label: seesEveryone ? "Reports" : "My hours" },
    // leads approve hours on their work items, so everyone gets the tab
    { key: "approvals", label: "Approvals" },
    ...(projectId ? [{ key: "activities" as const, label: "Activities" }] : []),
  ];

  return (
    <div className="flex flex-col gap-4 px-page-x py-4">
      <div className="flex items-center gap-1 border-b border-subtle" role="tablist">
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => setTab(item.key)}
            className={`-mb-px border-b-2 px-3 py-2 text-body-sm-medium ${
              tab === item.key
                ? "border-accent-primary text-primary"
                : "border-transparent text-secondary hover:text-primary"
            }`}
          >
            {item.label}
          </button>
        ))}
        {projectId && (
          <Link
            to={`/${workspaceSlug}/timesheets/`}
            className="ml-auto pb-1 text-caption-md-medium text-accent-primary hover:underline"
          >
            Whole timesheet, every project →
          </Link>
        )}
      </div>
      {projectId && tab === "week" && (
        <p className="-mt-2 text-caption-sm-regular text-tertiary">
          Only this project's work items are shown. You submit one week for the whole workspace.
        </p>
      )}
      {tab === "week" && (
        <TimesheetWeekGrid workspaceSlug={workspaceSlug} projectId={projectId} week={week} onWeekChange={setWeek} />
      )}
      {tab === "reports" && <TimesheetReport workspaceSlug={workspaceSlug} projectId={projectId} />}
      {tab === "approvals" && <TimesheetApprovals workspaceSlug={workspaceSlug} projectId={projectId} />}
      {tab === "activities" && projectId && (
        <TimesheetActivities workspaceSlug={workspaceSlug} projectId={projectId} isAdmin={isProjectAdmin} />
      )}
    </div>
  );
});
