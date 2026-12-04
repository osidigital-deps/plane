/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

export const localDay = (now: Date): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

/**
 * What the actual end date becomes when a work item moves between state groups, matching the server:
 * completing it fills in today unless a date is already there; reopening a completed item clears it.
 * Returns undefined when it does not change.
 */
export const nextActualEndDate = (
  fromGroup: string | undefined,
  toGroup: string | undefined,
  current: string | null,
  now: Date = new Date()
): string | null | undefined => {
  if (!toGroup) return undefined;
  if (toGroup === "completed") return current ? undefined : localDay(now);
  if (fromGroup === "completed" && current) return null;
  return undefined;
};
