/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
// services
import { APIService } from "@/services/api.service";
// types
import type { TWorkloadItem } from "@/components/workload/workload-utils";

export type TWorkloadProject = {
  id: string;
  identifier: string;
  name: string;
  /** the state that ticks an item off: the project's first "completed" state */
  done_state_id: string | null;
  /** people who can be given work in the project */
  member_ids: string[];
};

export type TWorkload = {
  projects: TWorkloadProject[];
  member_ids: string[];
  members: { id: string; display_name: string; avatar_url: string | null }[];
  items: TWorkloadItem[];
};

/** Team workload across the workspace (fork feature). */
export class WorkloadService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  getWorkload(workspaceSlug: string, projectIds: string[] = []): Promise<TWorkload> {
    return this.get(`/api/workspaces/${workspaceSlug}/workload/`, {
      params: projectIds.length ? { projects: projectIds.join(",") } : {},
    })
      .then((response) => response?.data as TWorkload)
      .catch((error) => {
        throw error?.response?.data;
      });
  }
}

export const workloadService = new WorkloadService();
