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
import { PlannerRoot } from "@/components/planner/planner-root";
// hooks
import { useProject } from "@/hooks/store/use-project";
import { IssuesStoreContext } from "@/hooks/use-issue-layout-store";
import type { Route } from "./+types/page";

function ProjectPlannerPage({ params }: Route.ComponentProps) {
  const { workspaceSlug, projectId } = params;
  const { getProjectById } = useProject();
  const project = getProjectById(projectId);

  return (
    <IssuesStoreContext.Provider value={EIssuesStoreType.PROJECT}>
      <PageHead title={project?.name ? `${project.name} - Planner` : undefined} />
      <div className="h-full w-full">
        <PlannerRoot workspaceSlug={workspaceSlug} projectId={projectId} />
      </div>
      <IssuePeekOverview />
    </IssuesStoreContext.Provider>
  );
}

export default observer(ProjectPlannerPage);
