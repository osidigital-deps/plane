/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
// services
import { APIService } from "@/services/api.service";

export type TMoveTargetProject = { id: string; name: string; identifier: string };

export type TMoveTargetWorkspace = {
  id: string;
  slug: string;
  name: string;
  is_current: boolean;
  projects: TMoveTargetProject[];
};

export type TMovePreview = {
  target: {
    workspace_id: string;
    workspace_slug: string;
    project_id: string;
    project_identifier: string;
    project_name: string;
    cross_workspace: boolean;
  };
  work_item: string;
  new_identifier: string;
  items: number;
  sub_items: number;
  state: { from: string | null; to: string | null };
  labels_created: string[];
  people_dropped: string[];
  dropped: string[];
};

export type TMoveResult = {
  id: string;
  project_id: string;
  workspace_slug: string;
  project_identifier: string;
  sequence_id: number;
  identifier: string;
  old_identifier: string;
  moved: number;
  moved_ids: string[];
};

/** Move a work item (with its sub-items) to another project, in this workspace or another one. */
export class IssueMoveService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  private url(workspaceSlug: string, projectId: string, issueId: string) {
    return `/api/workspaces/${workspaceSlug}/projects/${projectId}/issues/${issueId}/move/`;
  }

  async getTargets(workspaceSlug: string, projectId: string, issueId: string): Promise<TMoveTargetWorkspace[]> {
    return this.get(this.url(workspaceSlug, projectId, issueId))
      .then((response) => response?.data?.workspaces ?? [])
      .catch((error) => {
        throw error?.response?.data;
      });
  }

  async preview(
    workspaceSlug: string,
    projectId: string,
    issueId: string,
    targetProjectId: string
  ): Promise<TMovePreview> {
    return this.get(this.url(workspaceSlug, projectId, issueId), { params: { target_project_id: targetProjectId } })
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data;
      });
  }

  async move(workspaceSlug: string, projectId: string, issueId: string, targetProjectId: string): Promise<TMoveResult> {
    return this.post(this.url(workspaceSlug, projectId, issueId), { target_project_id: targetProjectId })
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data;
      });
  }
}

export const issueMoveService = new IssueMoveService();
