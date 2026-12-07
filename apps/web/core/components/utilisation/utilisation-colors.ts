/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TUKind } from "@/services/utilisation.service";
import { LEVEL_COLORS } from "../workload/workload-utils";

/**
 * Billability shade: the workload page's validated single-hue blue ramp, so "more billable" reads darker in
 * light mode and brighter in dark mode. Step 0 (under a sixth billable, zeros included) is a pale tint of the
 * same hue rather than no fill, so every month someone was employed reads as a filled cell.
 */
export const BILLABILITY_RAMP = {
  light: ["#e4edf8", ...LEVEL_COLORS.light.slice(1)],
  dark: ["#1d2838", ...LEVEL_COLORS.dark.slice(1)],
} as const;
export const RAMP_STEPS = 6;
export const RAMP_LABELS = ["<17%", "17%", "33%", "50%", "67%", "83%+"];

/** Text on a shaded cell: white on the strong steps, a dark blue ink on the pale ones. */
export const rampInk = (step: number, dark: boolean): string | undefined => {
  if (step < 0) return undefined;
  if (step === 0) return dark ? "#c9d9ee" : "#10213a";
  // contrast checked per step: white on light steps 3-5 (4.1-10.6:1) and dark steps 1-2 (7.0, 4.9:1);
  // dark ink everywhere else (5.6-13.7:1)
  return (dark ? step <= 2 : step >= 3) ? "#ffffff" : "#10213a";
};

/**
 * Delivery / Presales / Internal: the first three slots of the dataviz categorical palette.
 * node dataviz/scripts/validate_palette.js "#257de0,#f47230,#00b894" --mode light → ALL CHECKS PASS
 *   (worst adjacent CVD ΔE 12.6, normal ΔE 28.1; contrast WARN for orange 2.88 and aqua 2.54, so the bars carry
 *   direct total labels, a legend and a tooltip with the numbers)
 * node dataviz/scripts/validate_palette.js "#338ced,#e76624,#00a888" --mode dark → ALL CHECKS PASS
 */
export const KIND_COLORS: Record<TUKind, { light: string; dark: string }> = {
  delivery: { light: "#257de0", dark: "#338ced" },
  presales: { light: "#f47230", dark: "#e76624" },
  internal: { light: "#00b894", dark: "#00a888" },
};

/** Outlines for a month's total against the cap: green when fully utilised, red-orange when over. */
export const LOAD_RING = {
  full: { light: "#12a150", dark: "#3ccf7a" },
  over: { light: "#e5484d", dark: "#ff6b6b" },
} as const;

export const KIND_LABELS: Record<TUKind, string> = { delivery: "Delivery", presales: "Presales", internal: "Internal" };
