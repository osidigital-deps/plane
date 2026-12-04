/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TTeamMetricsCounts } from "@plane/types";

export const TEAM_METRICS_WINDOWS = [7, 14, 30, 90] as const;

/** Someone with this many work items in progress at the same time is juggling. */
export const JUGGLING_THRESHOLD = 3;

export type TDueSplit = {
  key: "on_time" | "reprioritized" | "delayed";
  label: string;
  count: number;
  percent: number;
  color: string;
};

/** How the work items due in the window ended up, as segments of a 100% bar. */
export const dueSplit = (counts: Pick<TTeamMetricsCounts, "on_time" | "reprioritized" | "delayed">): TDueSplit[] => {
  const total = counts.on_time + counts.reprioritized + counts.delayed;
  const percent = (value: number) => (total ? Math.round((value / total) * 1000) / 10 : 0);
  return [
    { key: "on_time", label: "On time", count: counts.on_time, percent: percent(counts.on_time), color: "#46A758" },
    {
      key: "reprioritized",
      label: "Re-prioritized",
      count: counts.reprioritized,
      percent: percent(counts.reprioritized),
      color: "#8B5CF6",
    },
    { key: "delayed", label: "Delayed", count: counts.delayed, percent: percent(counts.delayed), color: "#E5484D" },
  ];
};

export const formatRate = (rate: number | null): string => (rate === null ? "–" : `${Math.round(rate * 100)}%`);

export const isJuggling = (peak: number): boolean => peak >= JUGGLING_THRESHOLD;

/** Short relative label for a date-time, in whole days. */
export const daysAgo = (iso: string, now: Date = new Date()): string => {
  const days = Math.floor((now.getTime() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
};
