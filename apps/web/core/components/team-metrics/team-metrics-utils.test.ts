/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { daysAgo, dueSplit, formatRate, isJuggling } from "./team-metrics-utils";

describe("team metrics helpers", () => {
  it("splits due work into on time, re-prioritized and delayed", () => {
    const split = dueSplit({ on_time: 6, reprioritized: 2, delayed: 2 });
    expect(split.map((part) => [part.key, part.percent])).toEqual([
      ["on_time", 60],
      ["reprioritized", 20],
      ["delayed", 20],
    ]);
    expect(dueSplit({ on_time: 0, reprioritized: 0, delayed: 0 }).every((part) => part.percent === 0)).toBe(true);
  });

  it("formats rates and flags juggling", () => {
    expect(formatRate(null)).toBe("–");
    expect(formatRate(0.876)).toBe("88%");
    expect(isJuggling(2)).toBe(false);
    expect(isJuggling(3)).toBe(true);
  });

  it("says how long ago", () => {
    const now = new Date("2026-12-04T12:00:00Z");
    expect(daysAgo("2026-12-04T08:00:00Z", now)).toBe("today");
    expect(daysAgo("2026-12-03T08:00:00Z", now)).toBe("yesterday");
    expect(daysAgo("2026-11-30T08:00:00Z", now)).toBe("4 days ago");
  });
});
