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

export type TWorkload = {
  projects: { id: string; identifier: string; name: string }[];
  member_ids: string[];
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
