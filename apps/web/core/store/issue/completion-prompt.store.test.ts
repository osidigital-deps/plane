/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { COMPLETION_CANCELLED, completionPrompt, isCompleting } from "./completion-prompt.store";

const request = { issueName: "Ship it", stateName: "Done", startDate: "2026-12-01", dueDate: "2026-12-03" };

describe("completion prompt", () => {
  it("only asks when a work item moves into done from elsewhere", () => {
    expect(isCompleting("started", "completed")).toBe(true);
    expect(isCompleting(undefined, "completed")).toBe(true);
    expect(isCompleting("completed", "completed")).toBe(false);
    expect(isCompleting("started", "cancelled")).toBe(false);
  });

  it("starts from the date already recorded and resolves with the chosen one", async () => {
    const answer = completionPrompt.ask({ ...request, current: "2026-12-02" });
    expect(completionPrompt.pending?.defaultDate).toBe("2026-12-02");
    completionPrompt.settle("2026-12-04");
    await expect(answer).resolves.toBe("2026-12-04");
    expect(completionPrompt.pending).toBeNull();
  });

  it("a newer request cancels one still open", async () => {
    const first = completionPrompt.ask({ ...request, current: null });
    const second = completionPrompt.ask({ ...request, issueName: "Other", current: null });
    await expect(first).resolves.toBe(COMPLETION_CANCELLED);
    expect(completionPrompt.pending?.issueName).toBe("Other");
    completionPrompt.settle(COMPLETION_CANCELLED);
    await expect(second).resolves.toBe(COMPLETION_CANCELLED);
  });
});
