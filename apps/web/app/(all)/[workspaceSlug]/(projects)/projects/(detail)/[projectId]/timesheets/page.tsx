/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { EIssuesStoreType } from "@plane/types";
// components
import { PageHead } from "@/components/core/page-title";
import { IssuePeekOverview } from "@/components/issues/peek-overview";
import { TimesheetsRoot } from "@/components/timesheets/timesheets-root";
// hooks
import { useProject } from "@/hooks/store/use-project";
import { IssuesStoreContext } from "@/hooks/use-issue-layout-store";
import type { Route } from "./+types/page";

function ProjectTimesheetsPage({ params }: Route.ComponentProps) {
  const { workspaceSlug, projectId } = params;
  const { getProjectById } = useProject();
  const project = getProjectById(projectId);

  return (
    <IssuesStoreContext.Provider value={EIssuesStoreType.PROJECT}>
      <PageHead title={project?.name ? `${project.name} - Timesheets` : undefined} />
      <div className="h-full w-full overflow-auto">
        <TimesheetsRoot workspaceSlug={workspaceSlug} projectId={projectId} />
      </div>
      <IssuePeekOverview />
    </IssuesStoreContext.Provider>
  );
}

export default observer(ProjectTimesheetsPage);
