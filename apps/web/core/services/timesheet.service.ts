/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
// services
import { APIService } from "@/services/api.service";

export type TTimesheetStatus = "draft" | "submitted" | "approved" | "rejected";

export type TWorkItemRef = { id: string; identifier: string; name: string; project_id?: string };

/** What part of the work the hours went to (Discovery, Proposal, POC …); set per project. */
export type TActivityOption = { id: string; name: string };

export type TActivity = TActivityOption & { sort_order: number; is_active: boolean; in_use: boolean };

export type TItemStatus = "submitted" | "approved" | "rejected";

export type TItemApproval = {
  status: TItemStatus;
  approved_minutes: number | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  note: string;
};

export type TDayEntries = Record<string, { minutes: number; note: string }>;

export type TWeekRow = TWorkItemRef & {
  project_id: string;
  activity_id: string | null;
  activity_name: string | null;
  epic: TWorkItemRef | null;
  state_group: string | null;
  entries: TDayEntries;
  minutes: number;
  /** null until the week is submitted */
  approval: TItemApproval | null;
  /** who can approve this line; empty means the project admins */
  approvers: string[];
};

export type TWeek = {
  week_start: string;
  days: string[];
  member_id: string;
  status: TTimesheetStatus;
  submitted_at: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string;
  rows: TWeekRow[];
  candidates: (TWorkItemRef & {
    project_id: string;
    epic: TWorkItemRef | null;
    /** the person is its assignee or lead */
    mine: boolean;
    /** in progress, finished in the week, planned across it, or changed by the person during it */
    this_week: boolean;
    /** the person moved it from one state to another during the week */
    moved: boolean;
    state_group: string | null;
  })[];
  /** project id -> the activities to pick from; a project without any needs none */
  activities: Record<string, TActivityOption[]>;
  day_totals: Record<string, number>;
  total_minutes: number;
  can_review: boolean;
};

export type TWeekEntry = {
  issue_id: string;
  activity_id?: string | null;
  day: string;
  minutes: number;
  note?: string;
};

export type TReviewItem = TItemApproval & {
  member_id: string;
  issue: TWorkItemRef;
  project_id: string;
  epic: TWorkItemRef | null;
  minutes: number;
  entries: TDayEntries;
  activities: { name: string | null; minutes: number }[];
  approvers: string[];
};

export type TReview = {
  week_start: string;
  is_admin: boolean;
  items: TReviewItem[];
  /** admins only: everyone's week status */
  people: TReviewPerson[];
  waiting_elsewhere: { week_start: string; items: number }[];
};

export type TReviewPerson = {
  member_id: string;
  hours: number;
  status: TTimesheetStatus;
  submitted_at: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string;
};

export type TTimesheetReport = {
  from: string;
  to: string;
  scope: "project" | "member";
  can_review: boolean;
  totals: {
    hours: number;
    approved_hours: number;
    submitted_hours: number;
    draft_hours: number;
    people: number;
    work_items: number;
    epics: number;
  };
  by_member: {
    member_id: string;
    hours: number;
    approved_hours: number;
    submitted_hours: number;
    draft_hours: number;
  }[];
  by_epic: { epic: TWorkItemRef | null; hours: number; people: number; work_items: number }[];
  by_week: { week_start: string; hours: number; by_member: Record<string, number> }[];
  by_day: { day: string; hours: number }[];
  by_activity: { activity: string | null; hours: number; people: number }[];
  by_project: { project_id: string; hours: number }[];
  by_work_item: (TWorkItemRef & {
    epic_id: string | null;
    state_group: string | null;
    hours: number;
    people: number;
  })[];
};

export type TWorkLogs = {
  minutes: number;
  sub_item_minutes: number;
  total_minutes: number;
  by_member: { member_id: string; minutes: number }[];
  by_activity: { activity: string | null; minutes: number }[];
  activities: TActivityOption[];
  logs: { id: string; member_id: string; day: string; minutes: number; note: string; activity: string | null }[];
};

/** One day of a summary row: hours, the note for OSI's tool, and the work items behind them. */
export type TSummaryDay = {
  minutes: number;
  note: string;
  items: { identifier: string; name: string; project: string; activity: string; minutes: number }[];
};

/** A row of OSI's own timesheet tool: an OSI project and task, with hours and a note per day. */
export type TSummaryRow = {
  key: string;
  osi_project: string;
  osi_task: string;
  minutes: number;
  days: Record<string, TSummaryDay>;
};

export type TWeekSummary = {
  week_start: string;
  days: string[];
  /** Friday has hours, or the week is over */
  ready: boolean;
  ai_available: boolean;
  /** the model that wrote the notes; empty while they are the plain lists of work items */
  written_by: string;
  /** notes were written, but the hours or work changed since */
  stale: boolean;
  generated_at: string | null;
  default_osi_project: string;
  rows: TSummaryRow[];
};

/** Where a project's hours go in OSI's tool; blank means the default. */
export type TOsiSetting = { osi_project: string; osi_task: string; default_osi_project: string };

const unwrap = <T>(promise: Promise<{ data?: T } | undefined>): Promise<T> =>
  promise
    .then((response) => response?.data as T)
    .catch((error) => {
      throw error?.response?.data;
    });

/** Narrow a workspace timesheet call to one project (the project's Timesheets page). */
const scoped = (projectId?: string) => (projectId ? { project: projectId } : {});

/**
 * Timesheets: one week per person per workspace, with hours against work items from every project they are in,
 * weekly submit and per-item approval, the reports, and each project's activities.
 */
export class TimesheetService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  private ws(workspaceSlug: string) {
    return `/api/workspaces/${workspaceSlug}/timesheets`;
  }

  private base(workspaceSlug: string, projectId: string) {
    return `/api/workspaces/${workspaceSlug}/projects/${projectId}`;
  }

  getWeek(
    workspaceSlug: string,
    week: string,
    options: { memberId?: string; projectId?: string } = {}
  ): Promise<TWeek> {
    return unwrap(
      this.get(`${this.ws(workspaceSlug)}/week/`, {
        params: { week, ...(options.memberId ? { member: options.memberId } : {}), ...scoped(options.projectId) },
      })
    );
  }

  saveEntries(workspaceSlug: string, week: string, entries: TWeekEntry[], projectId?: string): Promise<TWeek> {
    return unwrap(this.put(`${this.ws(workspaceSlug)}/week/`, { week, entries, ...scoped(projectId) }));
  }

  setWeekStatus(
    workspaceSlug: string,
    week: string,
    action: "submit" | "withdraw"
  ): Promise<{ status: TTimesheetStatus }> {
    return unwrap(this.post(`${this.ws(workspaceSlug)}/week/submit/`, { week, action }));
  }

  getReview(workspaceSlug: string, week: string, projectId?: string): Promise<TReview> {
    return unwrap(this.get(`${this.ws(workspaceSlug)}/review/`, { params: { week, ...scoped(projectId) } }));
  }

  review(
    workspaceSlug: string,
    week: string,
    memberId: string,
    action: "approve" | "reject",
    options: { issueIds?: string[]; note?: string } = {}
  ): Promise<TReviewPerson & { reviewed: number }> {
    return unwrap(
      this.post(`${this.ws(workspaceSlug)}/review/`, {
        week,
        member_id: memberId,
        action,
        ...(options.issueIds ? { issue_ids: options.issueIds } : {}),
        note: options.note,
      })
    );
  }

  getReport(workspaceSlug: string, from: string, to: string, options: { memberId?: string; projectId?: string } = {}) {
    return unwrap<TTimesheetReport>(
      this.get(`${this.ws(workspaceSlug)}/report/`, {
        params: { from, to, ...(options.memberId ? { member: options.memberId } : {}), ...scoped(options.projectId) },
      })
    );
  }

  getSummary(workspaceSlug: string, week: string): Promise<TWeekSummary> {
    return unwrap(this.get(`${this.ws(workspaceSlug)}/summary/`, { params: { week } }));
  }

  /** Has Claude write the notes; rejects with the plain summary when it can't. */
  writeSummary(workspaceSlug: string, week: string): Promise<TWeekSummary> {
    return unwrap(this.post(`${this.ws(workspaceSlug)}/summary/`, { week }));
  }

  getOsiSetting(workspaceSlug: string, projectId: string): Promise<TOsiSetting> {
    return unwrap(this.get(`${this.base(workspaceSlug, projectId)}/timesheets/osi/`));
  }

  saveOsiSetting(
    workspaceSlug: string,
    projectId: string,
    data: Pick<TOsiSetting, "osi_project" | "osi_task">
  ): Promise<TOsiSetting> {
    return unwrap(this.put(`${this.base(workspaceSlug, projectId)}/timesheets/osi/`, data));
  }

  getActivities(workspaceSlug: string, projectId: string): Promise<TActivity[]> {
    return unwrap(this.get(`${this.base(workspaceSlug, projectId)}/timesheets/activities/`));
  }

  addActivities(
    workspaceSlug: string,
    projectId: string,
    data: { name: string } | { preset: "presales" }
  ): Promise<TActivity[]> {
    return unwrap(this.post(`${this.base(workspaceSlug, projectId)}/timesheets/activities/`, data));
  }

  updateActivity(
    workspaceSlug: string,
    projectId: string,
    activityId: string,
    data: Partial<Pick<TActivity, "name" | "sort_order" | "is_active">>
  ): Promise<TActivity[]> {
    return unwrap(this.patch(`${this.base(workspaceSlug, projectId)}/timesheets/activities/${activityId}/`, data));
  }

  removeActivity(workspaceSlug: string, projectId: string, activityId: string): Promise<TActivity[]> {
    return unwrap(this.delete(`${this.base(workspaceSlug, projectId)}/timesheets/activities/${activityId}/`));
  }

  getWorkLogs(workspaceSlug: string, projectId: string, issueId: string): Promise<TWorkLogs> {
    return unwrap(this.get(`${this.base(workspaceSlug, projectId)}/issues/${issueId}/work-logs/`));
  }

  logTime(
    workspaceSlug: string,
    projectId: string,
    issueId: string,
    data: { day: string; minutes: number; note?: string; activity_id?: string | null }
  ): Promise<TWorkLogs> {
    return unwrap(this.post(`${this.base(workspaceSlug, projectId)}/issues/${issueId}/work-logs/`, data));
  }
}

export const timesheetService = new TimesheetService();
