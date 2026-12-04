/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { nextActualEndDate } from "./actual-end-date";

const now = new Date(2026, 11, 4, 15, 30);

describe("nextActualEndDate", () => {
  it("fills in today when an item is completed", () => {
    expect(nextActualEndDate("started", "completed", null, now)).toBe("2026-12-04");
  });
  it("keeps a date that was already entered", () => {
    expect(nextActualEndDate("started", "completed", "2026-11-30", now)).toBeUndefined();
    expect(nextActualEndDate("completed", "completed", "2026-11-30", now)).toBeUndefined();
  });
  it("clears it when a completed item is reopened", () => {
    expect(nextActualEndDate("completed", "started", "2026-11-30", now)).toBeNull();
  });
  it("leaves open items alone", () => {
    expect(nextActualEndDate("backlog", "started", null, now)).toBeUndefined();
    expect(nextActualEndDate("started", undefined, null, now)).toBeUndefined();
  });
});
