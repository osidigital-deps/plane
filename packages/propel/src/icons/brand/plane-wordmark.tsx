/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import * as React from "react";

import type { ISvgIcons } from "../type";

export function PlaneWordmark({ width = "146", height = "44", className, color = "currentColor" }: ISvgIcons) {
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 146 44"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label="OSIris"
    >
      <text x="0" y="35" fontFamily="Inter, Helvetica, Arial, sans-serif" fontSize="38" fill={color}>
        <tspan fontWeight="800">OSI</tspan>
        <tspan fontWeight="500">ris</tspan>
      </text>
    </svg>
  );
}
