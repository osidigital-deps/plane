/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
// services
import { APIService } from "@/services/api.service";

export type TUKind = "delivery" | "presales" | "internal";

export type TUSettings = { annual_hours: number; fy_start_month: number; monthly_cap_hours: number };

export type TUPerson = {
  id: string;
  member_id: string;
  start_date: string;
  end_date: string | null;
  target_pct: number;
};

export type TUProject = { id: string; name: string; kind: TUKind; billable: boolean; entry_count: number };

/** `month` is the 1st (YYYY-MM-01); `hours` comes back as a decimal string. */
export type TUEntry = {
  person_id: string;
  project_id: string;
  month: string;
  hours: string | number;
  is_forecast: boolean;
};

export type TUtilisationYear = {
  fy: number;
  settings: TUSettings;
  people: TUPerson[];
  projects: TUProject[];
  entries: TUEntry[];
};

const unwrap = <T>(promise: Promise<{ data?: T } | undefined>): Promise<T> =>
  promise
    .then((response) => response?.data as T)
    .catch((error) => {
      throw error?.response?.data;
    });

/** Team utilisation (workspace admins only): people, projects and monthly hours for a financial year. */
export class UtilisationService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  private url(workspaceSlug: string, rest = "") {
    return `/api/workspaces/${workspaceSlug}/utilisation/${rest}`;
  }

  getYear(workspaceSlug: string, fy?: number): Promise<TUtilisationYear> {
    return unwrap(this.get(this.url(workspaceSlug), { params: fy ? { fy } : {} }));
  }

  patchSettings(workspaceSlug: string, data: Partial<TUSettings>): Promise<TUSettings> {
    return unwrap(this.patch(this.url(workspaceSlug, "settings/"), data));
  }

  createPerson(
    workspaceSlug: string,
    data: { member_id: string; start_date: string; end_date?: string | null; target_pct?: number }
  ): Promise<TUPerson> {
    return unwrap(this.post(this.url(workspaceSlug, "people/"), data));
  }

  updatePerson(
    workspaceSlug: string,
    id: string,
    data: Partial<Pick<TUPerson, "start_date" | "end_date" | "target_pct">> & { drop_outside?: boolean }
  ): Promise<TUPerson> {
    return unwrap(this.patch(this.url(workspaceSlug, `people/${id}/`), data));
  }

  deletePerson(workspaceSlug: string, id: string): Promise<void> {
    return unwrap(this.delete(this.url(workspaceSlug, `people/${id}/`)));
  }

  createProject(workspaceSlug: string, data: { name: string; kind: TUKind; billable?: boolean }): Promise<TUProject> {
    return unwrap(this.post(this.url(workspaceSlug, "projects/"), data));
  }

  updateProject(
    workspaceSlug: string,
    id: string,
    data: Partial<Pick<TUProject, "name" | "kind" | "billable">>
  ): Promise<TUProject> {
    return unwrap(this.patch(this.url(workspaceSlug, `projects/${id}/`), data));
  }

  deleteProject(workspaceSlug: string, id: string): Promise<void> {
    return unwrap(this.delete(this.url(workspaceSlug, `projects/${id}/`)));
  }

  /** Upserts one cell; 0 hours removes it. */
  saveEntry(workspaceSlug: string, entry: Omit<TUEntry, "hours"> & { hours: number }): Promise<unknown> {
    return unwrap(this.put(this.url(workspaceSlug, "entries/"), entry));
  }
}

export const utilisationService = new UtilisationService();
