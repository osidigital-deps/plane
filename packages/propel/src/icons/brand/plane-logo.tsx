/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import * as React from "react";

import type { ISvgIcons } from "../type";

/** The OSIris eye: an iris with a clock face (hour hand at three, minute hand at twelve), drawn in a 64 x 64 box. */
export function OsirisMark({ color }: { color: string }) {
  const maskId = `osiris-hands-${React.useId().replace(/:/g, "")}`;
  return (
    <>
      <path
        fillRule="evenodd"
        fill={color}
        d="M3 32C14 11.5 50 11.5 61 32C50 52.5 14 52.5 3 32ZM11.5 32C20.5 19.5 43.5 19.5 52.5 32C43.5 44.5 20.5 44.5 11.5 32Z"
      />
      <mask id={maskId}>
        <rect x="0" y="0" width="64" height="64" fill="#fff" />
        <rect x="30.6" y="30.6" width="8.2" height="2.8" rx="1.4" fill="#000" />
        <rect x="30.6" y="24.2" width="2.8" height="9.2" rx="1.4" fill="#000" />
        <circle cx="32" cy="32" r="2" fill="#000" />
      </mask>
      <circle cx="32" cy="32" r="11.5" fill={color} mask={`url(#${maskId})`} />
    </>
  );
}

export function PlaneLogo({ width = "85", height = "52", className, color = "currentColor" }: ISvgIcons) {
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 9 64 46"
      fill={color}
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label="OSIris"
    >
      <OsirisMark color={color} />
    </svg>
  );
}
