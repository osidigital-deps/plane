/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { redirect } from "react-router";
import type { Route } from "./+types/page";

/** Timesheets are a workspace page now; old project links land there. */
export function clientLoader({ params }: Route.ClientLoaderArgs) {
  throw redirect(`/${params.workspaceSlug}/timesheets/`);
}

export default function ProjectTimesheetsPage() {
  return null;
}
