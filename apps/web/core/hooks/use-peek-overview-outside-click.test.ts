/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { isClickInDialog } from "./use-peek-overview-outside-click";

// The tests run without a DOM, so these stand in for the two methods the check uses.
const peek = {} as Node;
const targetInside = (dialog: { contains: (node: Node) => boolean } | null) =>
  ({ closest: (selector: string) => (selector.includes('[role="dialog"]') ? dialog : null) }) as unknown as Element;

describe("isClickInDialog", () => {
  it("is true for a click in a dialog opened over the peek view", () => {
    expect(isClickInDialog(targetInside({ contains: () => false }), peek)).toBe(true);
  });

  it("is false for a click that is not in a dialog", () => {
    expect(isClickInDialog(targetInside(null), peek)).toBe(false);
  });

  it("is false when the peek view itself sits in that dialog", () => {
    expect(isClickInDialog(targetInside({ contains: (node) => node === peek }), peek)).toBe(false);
  });
});
