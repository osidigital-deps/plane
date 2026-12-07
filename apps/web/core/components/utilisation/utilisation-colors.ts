/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TUKind } from "@/services/utilisation.service";
import { EARLY_COLORS, lateTextIsLight } from "../workload/workload-utils";

/**
 * Billability shade: the workload page's validated single-hue green ramp (6 steps, step 0 = no fill), so
 * "more billable" reads darker in light mode and brighter in dark mode, as "done early" does there.
 */
export const BILLABILITY_RAMP = EARLY_COLORS;
export const RAMP_STEPS = 6;
export const RAMP_LABELS = ["<17%", "17%", "33%", "50%", "67%", "83%+"];

/** Text on a shaded cell: white on the strong steps, a dark green ink on the pale ones. */
export const rampInk = (step: number, dark: boolean): string | undefined =>
  step <= 0 ? undefined : lateTextIsLight(step, dark) ? "#ffffff" : "#08240f";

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

export const KIND_LABELS: Record<TUKind, string> = { delivery: "Delivery", presales: "Presales", internal: "Internal" };
