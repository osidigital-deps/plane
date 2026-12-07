/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { ReactNode } from "react";
import { useState } from "react";
import { observer } from "mobx-react";
import { useTheme } from "next-themes";
import { Avatar } from "@plane/ui";
import { getFileURL } from "@plane/utils";
// hooks
import { useMember } from "@/hooks/store/use-member";
// services
import type { TUProject, TUtilisationYear } from "@/services/utilisation.service";
// local
import {
  BILLABILITY_RAMP,
  KIND_COLORS,
  KIND_LABELS,
  LOAD_RING,
  RAMP_LABELS,
  RAMP_STEPS,
  rampInk,
} from "./utilisation-colors";
import type { TByKind, TMonthCell, TPersonYear } from "./utilisation-utils";
import { FULL_FROM, KINDS, fmtHours, fmtPct, monthCell, personYear, shadeStep, teamByMonth } from "./utilisation-utils";

type Props = {
  year: TUtilisationYear;
  months: string[];
  projectsById: Record<string, TUProject>;
  today: Date;
};

type TShow = "pct" | "hours";

const monthLabel = (month: string) =>
  new Date(`${month}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", timeZone: "UTC" });

function Split({ byKind }: { byKind: TByKind }) {
  return (
    <>
      {KINDS.map((kind) => (
        <div key={kind} className="flex justify-between gap-3">
          <span>{KIND_LABELS[kind]}</span>
          <span className="tabular-nums">{fmtHours(byKind[kind])} h</span>
        </div>
      ))}
    </>
  );
}

/** Projected billability against the person's target, as a pill: green on target, red with the shortfall. */
function TargetBadge({ stats, target }: { stats: TPersonYear; target: number }) {
  if (stats.projectedPct === null) return <span className="block text-center text-tertiary">–</span>;
  const met = stats.needed === 0;
  return (
    <div
      className={`flex h-9 min-w-[7.5rem] flex-col items-center justify-center rounded-[3px] px-2 leading-tight ${
        met ? "bg-success-subtle text-success-primary" : "bg-danger-subtle text-danger-primary"
      }`}
      title={
        met
          ? `Projected ${fmtPct(stats.projectedPct)} against a ${target}% target`
          : `Projected ${fmtPct(stats.projectedPct)} against a ${target}% target: ${fmtHours(stats.needed)} more billable hours needed`
      }
    >
      <span className="text-caption-md-semibold whitespace-nowrap tabular-nums">
        {met ? "✓" : "✗"} {fmtPct(stats.projectedPct)} / {target}%
      </span>
      <span className="text-[10px] whitespace-nowrap opacity-80">
        {met ? "on target" : `+${fmtHours(stats.needed)} h short`}
      </span>
    </div>
  );
}

/**
 * The year month by month: one row per person, shaded darker the more of their available hours were billable,
 * and below it the team's hours split into delivery, presales and internal.
 */
export const MonthView = observer(function MonthView({ year, months, projectsById, today }: Props) {
  const { resolvedTheme } = useTheme();
  const dark = !!resolvedTheme?.includes("dark");
  const mode = dark ? "dark" : "light";
  const { getUserDetails } = useMember();
  const [show, setShow] = useState<TShow>("hours");
  // one tooltip, fixed to the viewport so the scrolling grid can't clip it
  const [tip, setTip] = useState<{ x: number; y: number; below: boolean; content: ReactNode } | null>(null);
  const hover = (content: ReactNode) => ({
    onMouseEnter: (event: React.MouseEvent<HTMLElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      const below = rect.top < 220;
      setTip({ x: rect.left + rect.width / 2, y: below ? rect.bottom + 4 : rect.top - 4, below, content });
    },
    onMouseLeave: () => setTip(null),
  });

  const name = (memberId: string) => getUserDetails(memberId)?.display_name ?? "Former member";
  const team = teamByMonth(months, year.entries, projectsById);
  const maxTotal = Math.max(1, ...team.map((t) => t.total));
  const current = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-01`;

  const cellBox = (cell: TMonthCell, key: string, extra?: ReactNode) => {
    const step = shadeStep(cell.pct, RAMP_STEPS);
    const fill = step >= 0 ? BILLABILITY_RAMP[mode][step] : undefined;
    const ring = cell.load === "full" || cell.load === "over" ? LOAD_RING[cell.load][mode] : undefined;
    return (
      <td key={key} className="p-0">
        <div
          className={`relative flex h-9 min-w-[4.25rem] items-center justify-center rounded-[3px] text-caption-md-semibold tabular-nums transition-[filter] ${
            cell.outside ? "bg-layer-1/60" : "cursor-default hover:brightness-110"
          }`}
          {...(cell.outside
            ? {}
            : hover(
                <>
                  {extra}
                  <Split byKind={cell.byKind} />
                  <div className="mt-1 flex justify-between gap-3 border-t border-subtle pt-1">
                    <span>Billable</span>
                    <span className="tabular-nums">
                      {fmtHours(cell.billable)} of {fmtHours(cell.available)} h · {fmtPct(cell.pct)}
                    </span>
                  </div>
                  {cell.load !== "none" && (
                    <div className="flex justify-between gap-3">
                      <span>All hours</span>
                      <span className="tabular-nums">
                        {fmtHours(cell.total)} of {fmtHours(cell.cap)} h
                        {cell.load === "over" ? " · over-utilised" : cell.load === "full" ? " · fully utilised" : ""}
                      </span>
                    </div>
                  )}
                  {cell.forecastOnly && <span className="text-tertiary">Forecast</span>}
                </>
              ))}
          style={{
            backgroundColor: fill,
            color: rampInk(step, dark),
            boxShadow: ring ? `inset 0 0 0 2px ${ring}` : undefined,
          }}
        >
          {!cell.outside && (
            <>
              <span>
                {show === "pct" ? fmtPct(cell.pct) : fmtHours(cell.billable)}
                {cell.forecastOnly && <span className="opacity-70">*</span>}
              </span>
              {cell.load === "over" && (
                <span
                  className="absolute top-0.5 right-1 text-[9px] leading-none"
                  style={{ color: ring }}
                  aria-label="over-utilised"
                >
                  ▲
                </span>
              )}
            </>
          )}
        </div>
      </td>
    );
  };

  if (year.people.length === 0)
    return <p className="text-body-sm-regular text-tertiary">Add people on the People tab to see the year.</p>;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3 text-caption-md-regular text-secondary">
        <div className="flex items-center gap-1 rounded-md border border-subtle p-0.5">
          {(["pct", "hours"] as TShow[]).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setShow(value)}
              className={`rounded-sm px-2 py-0.5 ${show === value ? "bg-layer-2 text-primary" : "hover:bg-layer-1"}`}
            >
              {value === "pct" ? "Billability %" : "Billable hours"}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2" aria-label="Billability shades">
          <span>Billable</span>
          <span className="flex overflow-hidden rounded-sm">
            {RAMP_LABELS.map((label, step) => (
              <span
                key={label}
                title={label}
                className="inline-block h-3 w-6"
                style={{ backgroundColor: BILLABILITY_RAMP[mode][step] }}
              />
            ))}
          </span>
          <span className="tabular-nums">0% → 100%</span>
        </div>
        <span>* forecast</span>
        <span className="flex items-center gap-1">
          <span
            className="inline-block size-3 rounded-sm"
            style={{ boxShadow: `inset 0 0 0 2px ${LOAD_RING.full[mode]}` }}
          />
          fully utilised ({Math.round(FULL_FROM * year.settings.monthly_cap_hours)}–{year.settings.monthly_cap_hours} h)
        </span>
        <span className="flex items-center gap-1">
          <span
            className="inline-block size-3 rounded-sm"
            style={{ boxShadow: `inset 0 0 0 2px ${LOAD_RING.over[mode]}` }}
          />
          ▲ over-utilised (&gt;{year.settings.monthly_cap_hours} h)
        </span>
      </div>

      <div className="overflow-x-auto rounded-lg border border-subtle bg-surface-1 p-3">
        <table className="w-full border-separate text-caption-md-regular" style={{ borderSpacing: 3 }}>
          <thead>
            <tr>
              <th className="sticky left-0 z-20 bg-surface-1" />
              {months.map((month) => (
                <th
                  key={month}
                  className={`pb-1.5 text-center text-caption-sm-semibold tracking-wide uppercase ${
                    month === current ? "text-accent-primary" : "text-tertiary"
                  }`}
                  title={month >= current ? "Forecast month" : undefined}
                >
                  {monthLabel(month)}
                  {month >= current && "*"}
                </th>
              ))}
              <th className="w-3" />
              <th className="pb-1.5 text-center text-caption-sm-semibold tracking-wide text-tertiary uppercase">
                Year
              </th>
              <th className="pb-1.5 pl-2 text-center text-caption-sm-semibold tracking-wide text-tertiary uppercase">
                Target
              </th>
            </tr>
          </thead>
          <tbody>
            {year.people.map((person) => {
              const stats = personYear(person, months, year.entries, projectsById, year.settings, today);
              const cells = months.map((month) => ({
                month,
                cell: monthCell(person, month, year.entries, projectsById, year.settings),
              }));
              const yearByKind = { delivery: 0, presales: 0, internal: 0 };
              for (const { cell } of cells) for (const kind of KINDS) yearByKind[kind] += cell.byKind[kind];
              const yearCell: TMonthCell = {
                available: stats.available,
                billable: stats.actualBillable + stats.forecastBillable,
                total: KINDS.reduce((sum, kind) => sum + yearByKind[kind], 0),
                pct: stats.projectedPct,
                byKind: yearByKind,
                forecastOnly: false,
                belowTarget: stats.projectedPct !== null && stats.projectedPct < person.target_pct / 100,
                outside: stats.available === 0,
                cap: 0,
                load: "none",
              };
              const member = getUserDetails(person.member_id);
              return (
                <tr key={person.id}>
                  <td className="sticky left-0 z-10 bg-surface-1 pr-4">
                    <span className="flex items-center gap-2 whitespace-nowrap">
                      <Avatar name={member?.display_name} src={getFileURL(member?.avatar_url ?? "")} size="sm" />
                      <span className="max-w-40 truncate text-body-sm-semibold">{name(person.member_id)}</span>
                      <span className="text-caption-md-regular text-tertiary" title="Target billability">
                        ({person.target_pct}%)
                      </span>
                    </span>
                  </td>
                  {cells.map(({ month, cell }) => cellBox(cell, month))}
                  <td className="w-3 p-0" />
                  {cellBox(
                    yearCell,
                    "year",
                    <div className="mb-1 font-medium">Projected for the year · target {person.target_pct}%</div>
                  )}
                  <td className="pl-2">
                    <TargetBadge stats={stats} target={person.target_pct} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col gap-2 rounded-md border border-subtle p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-body-sm-medium">Team hours by month</h4>
          <div className="flex items-center gap-3 text-caption-md-regular text-secondary">
            {KINDS.map((kind) => (
              <span key={kind} className="flex items-center gap-1">
                <span className="inline-block size-3 rounded-sm" style={{ backgroundColor: KIND_COLORS[kind][mode] }} />
                {KIND_LABELS[kind]}
              </span>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto">
          <div className="flex min-w-[40rem] items-end gap-1.5" style={{ height: 150 }}>
            {team.map((t) => (
              <div
                key={t.month}
                className="relative flex h-full flex-1 flex-col items-center justify-end"
                {...(t.total > 0
                  ? hover(
                      <>
                        <div className="mb-1 font-medium">{monthLabel(t.month)}</div>
                        <Split byKind={t.byKind} />
                        <div className="mt-1 flex justify-between border-t border-subtle pt-1">
                          <span>Total</span>
                          <span className="tabular-nums">{fmtHours(t.total)} h</span>
                        </div>
                      </>
                    )
                  : {})}
              >
                <span className="mb-0.5 text-caption-sm-medium text-secondary tabular-nums">
                  {t.total ? fmtHours(t.total) : ""}
                </span>
                <div
                  className="flex w-full max-w-10 flex-col-reverse gap-[2px]"
                  style={{ height: `${(t.total / maxTotal) * 110}px` }}
                >
                  {KINDS.map((kind, index) =>
                    t.byKind[kind] > 0 ? (
                      <div
                        key={kind}
                        className={
                          index === KINDS.length - 1 || KINDS.slice(index + 1).every((k) => !t.byKind[k])
                            ? "rounded-t-[4px]"
                            : ""
                        }
                        style={{
                          backgroundColor: KIND_COLORS[kind][mode],
                          height: `${(t.byKind[kind] / t.total) * 100}%`,
                        }}
                      />
                    ) : null
                  )}
                </div>
                <span className="mt-1 text-caption-sm-regular text-tertiary">{monthLabel(t.month)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
      {tip && (
        <div
          role="tooltip"
          className="pointer-events-none fixed z-50 flex w-52 -translate-x-1/2 flex-col gap-0.5 rounded-md border border-subtle bg-surface-1 p-2 text-caption-sm-regular text-primary shadow-raised-200"
          style={{ left: tip.x, top: tip.y, transform: `translate(-50%, ${tip.below ? "0" : "-100%"})` }}
        >
          {tip.content}
        </div>
      )}
    </div>
  );
});
