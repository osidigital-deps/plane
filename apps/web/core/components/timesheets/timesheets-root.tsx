/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
// hooks
import { useMember } from "@/hooks/store/use-member";
import { useUserPermissions } from "@/hooks/store/user";
// local
import { TimesheetApprovals } from "./timesheet-approvals";
import { TimesheetReport } from "./timesheet-report";
import { mondayOf, todayIso } from "./timesheet-utils";
import { TimesheetWeekGrid } from "./week-grid";

type TTab = "week" | "reports" | "approvals";

type Props = { workspaceSlug: string; projectId: string };

export const TimesheetsRoot = observer(function TimesheetsRoot(props: Props) {
  const { workspaceSlug, projectId } = props;
  const {
    project: { fetchProjectMembers, getProjectMemberIds },
  } = useMember();
  const { getProjectRoleByWorkspaceSlugAndProjectId } = useUserPermissions();
  const isAdmin = (getProjectRoleByWorkspaceSlugAndProjectId(workspaceSlug, projectId) ?? 0) >= 20;
  const [tab, setTab] = useState<TTab>("week");
  const [week, setWeek] = useState(() => mondayOf(todayIso()));

  useEffect(() => {
    if (!getProjectMemberIds(projectId, false)) void fetchProjectMembers(workspaceSlug, projectId);
  }, [workspaceSlug, projectId, getProjectMemberIds, fetchProjectMembers]);

  const tabs: { key: TTab; label: string }[] = [
    { key: "week", label: "My week" },
    { key: "reports", label: isAdmin ? "Reports" : "My hours" },
    // leads approve hours on their work items, so everyone gets the tab
    { key: "approvals", label: "Approvals" },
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
      </div>
      {tab === "week" && (
        <TimesheetWeekGrid workspaceSlug={workspaceSlug} projectId={projectId} week={week} onWeekChange={setWeek} />
      )}
      {tab === "reports" && <TimesheetReport workspaceSlug={workspaceSlug} projectId={projectId} />}
      {tab === "approvals" && <TimesheetApprovals workspaceSlug={workspaceSlug} projectId={projectId} />}
    </div>
  );
});
