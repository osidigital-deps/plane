/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
// services
import { APIService } from "@/services/api.service";

export type TTimesheetStatus = "draft" | "submitted" | "approved" | "rejected";

export type TWorkItemRef = { id: string; identifier: string; name: string };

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
  candidates: (TWorkItemRef & { epic: TWorkItemRef | null; mine: boolean })[];
  day_totals: Record<string, number>;
  total_minutes: number;
  can_review: boolean;
};

export type TWeekEntry = { issue_id: string; day: string; minutes: number; note?: string };

export type TReviewItem = TItemApproval & {
  member_id: string;
  issue: TWorkItemRef;
  epic: TWorkItemRef | null;
  minutes: number;
  entries: TDayEntries;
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
  logs: { id: string; member_id: string; day: string; minutes: number; note: string }[];
};

const unwrap = <T>(promise: Promise<{ data?: T } | undefined>): Promise<T> =>
  promise
    .then((response) => response?.data as T)
    .catch((error) => {
      throw error?.response?.data;
    });

/** Timesheets: hours against work items, weekly submit and approve, and the reports. */
export class TimesheetService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  private base(workspaceSlug: string, projectId: string) {
    return `/api/workspaces/${workspaceSlug}/projects/${projectId}`;
  }

  getWeek(workspaceSlug: string, projectId: string, week: string, memberId?: string): Promise<TWeek> {
    return unwrap(
      this.get(`${this.base(workspaceSlug, projectId)}/timesheets/week/`, {
        params: { week, ...(memberId ? { member: memberId } : {}) },
      })
    );
  }

  saveEntries(workspaceSlug: string, projectId: string, week: string, entries: TWeekEntry[]): Promise<TWeek> {
    return unwrap(this.put(`${this.base(workspaceSlug, projectId)}/timesheets/week/`, { week, entries }));
  }

  setWeekStatus(
    workspaceSlug: string,
    projectId: string,
    week: string,
    action: "submit" | "withdraw"
  ): Promise<{ status: TTimesheetStatus }> {
    return unwrap(this.post(`${this.base(workspaceSlug, projectId)}/timesheets/week/submit/`, { week, action }));
  }

  getReview(workspaceSlug: string, projectId: string, week: string): Promise<TReview> {
    return unwrap(this.get(`${this.base(workspaceSlug, projectId)}/timesheets/review/`, { params: { week } }));
  }

  review(
    workspaceSlug: string,
    projectId: string,
    week: string,
    memberId: string,
    action: "approve" | "reject",
    options: { issueIds?: string[]; note?: string } = {}
  ): Promise<TReviewPerson & { reviewed: number }> {
    return unwrap(
      this.post(`${this.base(workspaceSlug, projectId)}/timesheets/review/`, {
        week,
        member_id: memberId,
        action,
        ...(options.issueIds ? { issue_ids: options.issueIds } : {}),
        note: options.note,
      })
    );
  }

  getReport(workspaceSlug: string, projectId: string, from: string, to: string, memberId?: string) {
    return unwrap<TTimesheetReport>(
      this.get(`${this.base(workspaceSlug, projectId)}/timesheets/report/`, {
        params: { from, to, ...(memberId ? { member: memberId } : {}) },
      })
    );
  }

  getWorkLogs(workspaceSlug: string, projectId: string, issueId: string): Promise<TWorkLogs> {
    return unwrap(this.get(`${this.base(workspaceSlug, projectId)}/issues/${issueId}/work-logs/`));
  }

  logTime(
    workspaceSlug: string,
    projectId: string,
    issueId: string,
    data: { day: string; minutes: number; note?: string }
  ): Promise<TWorkLogs> {
    return unwrap(this.post(`${this.base(workspaceSlug, projectId)}/issues/${issueId}/work-logs/`, data));
  }
}

export const timesheetService = new TimesheetService();
