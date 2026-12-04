/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { defineConfig } from "vitest/config";

// Unit tests for pure logic only (no React Router plugin, no DOM).
export default defineConfig({
  test: {
    include: ["core/**/*.test.ts"],
    environment: "node",
  },
});
