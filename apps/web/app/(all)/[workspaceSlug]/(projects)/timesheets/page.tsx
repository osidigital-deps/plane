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
import { IssuesStoreContext } from "@/hooks/use-issue-layout-store";
// local
import type { Route } from "./+types/page";

function TimesheetsPage({ params }: Route.ComponentProps) {
  const { workspaceSlug } = params;
  return (
    <IssuesStoreContext.Provider value={EIssuesStoreType.GLOBAL}>
      <PageHead title="Timesheets" />
      <div className="relative h-full w-full overflow-auto">
        <TimesheetsRoot workspaceSlug={workspaceSlug} />
      </div>
      <IssuePeekOverview />
    </IssuesStoreContext.Provider>
  );
}

export default observer(TimesheetsPage);
