/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type { TTeamMetrics } from "@plane/types";
// services
import { APIService } from "@/services/api.service";

type THoldResponse = { id: string; state_id: string; held_for_id: string | null };

export class TeamMetricsService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async getMetrics(workspaceSlug: string, projectId: string, days: number, leadId?: string): Promise<TTeamMetrics> {
    return this.get(`/api/workspaces/${workspaceSlug}/projects/${projectId}/team-metrics/`, {
      params: { days, ...(leadId ? { lead_id: leadId } : {}) },
    })
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data;
      });
  }

  /** Move a work item to "On hold", optionally recording the work item that pushed it aside. */
  async hold(workspaceSlug: string, projectId: string, issueId: string, heldForId?: string): Promise<THoldResponse> {
    return this.post(`/api/workspaces/${workspaceSlug}/projects/${projectId}/issues/${issueId}/hold/`, {
      held_for_id: heldForId ?? null,
    })
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data;
      });
  }

  /** Take a work item off hold, back to the state it was in before. */
  async resume(workspaceSlug: string, projectId: string, issueId: string): Promise<THoldResponse> {
    return this.delete(`/api/workspaces/${workspaceSlug}/projects/${projectId}/issues/${issueId}/hold/`)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data;
      });
  }
}

export const teamMetricsService = new TeamMetricsService();
