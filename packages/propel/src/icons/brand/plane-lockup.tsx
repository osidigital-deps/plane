/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import * as React from "react";

import type { ISvgIcons } from "../type";
import { OsirisMark } from "./plane-logo";

export function PlaneLockup({ width = "253", height = "53", className, color = "currentColor" }: ISvgIcons) {
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 253 53"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label="OSIris"
    >
      <g transform="translate(0 -12.5) scale(1.22)">
        <OsirisMark color={color} />
      </g>
      <text x="88" y="41" fontFamily="Inter, Helvetica, Arial, sans-serif" fontSize="42" fill={color}>
        <tspan fontWeight="800">OSI</tspan>
        <tspan fontWeight="500">ris</tspan>
      </text>
    </svg>
  );
}
