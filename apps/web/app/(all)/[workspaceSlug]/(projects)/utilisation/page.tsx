/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
// components
import { PageHead } from "@/components/core/page-title";
import { UtilisationRoot } from "@/components/utilisation/utilisation-root";
// local
import type { Route } from "./+types/page";

function UtilisationPage({ params }: Route.ComponentProps) {
  const { workspaceSlug } = params;
  return (
    <>
      <PageHead title="Team utilisation" />
      <div className="relative h-full w-full overflow-auto">
        <UtilisationRoot workspaceSlug={workspaceSlug} />
      </div>
    </>
  );
}

export default observer(UtilisationPage);
