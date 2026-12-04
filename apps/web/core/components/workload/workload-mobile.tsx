/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { ReactNode } from "react";
import { observer } from "mobx-react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Avatar } from "@plane/ui";
// local
import type { TBucket, TMemberLoad } from "./workload-utils";
import {
  EARLY_COLORS,
  LATE_COLORS,
  LEAD_COLORS,
  LEVEL_COLORS,
  LEVEL_LABELS,
  UNDATED,
  bucketTitle,
  cellLook,
  isWorkingDay,
} from "./workload-utils";

export type TMobileUnit = "day" | "week";
/** How many squares each phone view shows: two weeks of days (a row per week), or eight weeks. */
export const MOBILE_COUNT: Record<TMobileUnit, number> = { day: 14, week: 8 };
const WEEKDAYS = [
  { key: "mon", label: "M" },
  { key: "tue", label: "T" },
  { key: "wed", label: "W" },
  { key: "thu", label: "T" },
  { key: "fri", label: "F" },
  { key: "sat", label: "S" },
  { key: "sun", label: "S" },
];

type TSelection = { memberId: string; bucketKey: string };

type Props = {
  unit: TMobileUnit;
  onUnit: (unit: TMobileUnit) => void;
  buckets: TBucket[];
  onEarlier: () => void;
  onToday: () => void;
  onLater: () => void;
  /** the project and people pickers, shared with the desktop layout */
  filters: ReactNode;
  people: string[];
  load: Record<string, TMemberLoad>;
  name: (id: string) => string;
  avatar: (id: string) => string;
  currentUserId?: string;
  today: string;
  dark: boolean;
  isLoading: boolean;
  hasData: boolean;
  selected: TSelection | null;
  onSelect: (selection: TSelection | null) => void;
};

const shortDay = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });

/**
 * The workload on a phone: one card per person with their next two weeks (or eight weeks) as a grid of
 * tappable days, coloured the same way as the desktop heat map. Tapping a day opens its checklist.
 */
export const WorkloadMobile = observer(function WorkloadMobile(props: Props) {
  const { unit, buckets, people, load, today, dark, selected } = props;
  const mode = dark ? "dark" : "light";
  const first = buckets[0];
  const last = buckets[buckets.length - 1];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* controls: range, then filters; both stay put while the cards scroll */}
      <div className="flex flex-col gap-2 border-b border-subtle px-3 pt-3 pb-2">
        <div className="flex items-center gap-2">
          <div className="flex overflow-hidden rounded-md border border-subtle">
            <button type="button" aria-label="Earlier" onClick={props.onEarlier} className="px-2.5 py-1.5">
              <ChevronLeft className="size-4" />
            </button>
            <button
              type="button"
              onClick={props.onToday}
              className="border-x border-subtle px-3 py-1.5 text-caption-md-medium"
            >
              Today
            </button>
            <button type="button" aria-label="Later" onClick={props.onLater} className="px-2.5 py-1.5">
              <ChevronRight className="size-4" />
            </button>
          </div>
          <span className="min-w-0 flex-1 truncate text-body-xs-medium">
            {first && last ? `${shortDay(first.start)} – ${shortDay(last.end)}` : ""}
          </span>
          <div className="flex overflow-hidden rounded-md border border-subtle" role="group" aria-label="Show by">
            {(["day", "week"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={unit === option}
                onClick={() => props.onUnit(option)}
                className={`px-2.5 py-1.5 text-caption-md-medium ${
                  unit === option ? "bg-layer-1 text-primary" : "text-secondary"
                }`}
              >
                {option === "day" ? "Days" : "Weeks"}
              </button>
            ))}
          </div>
        </div>
        <div className="-mx-3 flex items-center gap-2 overflow-x-auto px-3 pb-0.5 whitespace-nowrap [&>*]:flex-shrink-0">
          {props.filters}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-2 pb-[calc(env(safe-area-inset-bottom)+24px)]">
        {/* what the colours mean, folded away until asked */}
        <details className="mb-2 rounded-md border border-subtle px-3 py-2 text-caption-sm-regular text-tertiary">
          <summary className="cursor-pointer text-caption-sm-medium text-secondary">What the colours mean</summary>
          <div className="mt-2 flex flex-col gap-2">
            <Scale
              label="Blue: most work items at once"
              colors={LEVEL_COLORS[mode].slice(1)}
              names={LEVEL_LABELS.slice(1)}
            />
            <Scale label="Red: overdue, darker the longer it is missed" colors={LATE_COLORS[mode].slice(1)} />
            <Scale label="Green ✓: done on time, darker the earlier" colors={EARLY_COLORS[mode].slice(1)} />
            <span className="flex items-center gap-1.5">
              <LeadMark count={1} dark={dark} /> leading 1, not doing it
            </span>
            <span>
              {unit === "day" ? "Each square is a day." : "Each square is a week, showing its busiest day."} Tap one to
              tick work off or add a task.
            </span>
          </div>
        </details>

        {props.isLoading && !props.hasData && <p className="p-4 text-body-sm-regular text-tertiary">Loading…</p>}
        {props.hasData && people.length === 0 && (
          <p className="p-4 text-body-sm-regular text-tertiary">No one matches.</p>
        )}

        <ul className="flex flex-col gap-2">
          {people.map((memberId) => {
            const memberLoad = load[memberId];
            const undated = memberLoad?.undatedIds.length ?? 0;
            const doing = memberLoad?.today.doing ?? 0;
            const late = memberLoad?.today.late ?? 0;
            const leading = memberLoad?.today.leading ?? 0;
            return (
              <li key={memberId} className="rounded-lg border border-subtle bg-surface-1 p-2.5">
                <div className="mb-2 flex items-center gap-2">
                  <Avatar name={props.name(memberId)} src={props.avatar(memberId)} size="md" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-body-sm-medium text-primary">
                      {props.name(memberId)}
                      {memberId === props.currentUserId ? " (you)" : ""}
                    </div>
                    <div className="text-caption-sm-regular text-tertiary">
                      Today <span className={doing ? "text-primary" : ""}>{doing ? `doing ${doing}` : "free"}</span>
                      {late > 0 && <span className="text-danger-primary"> · {late} overdue</span>}
                      {leading > 0 && <span> · leading {leading}</span>}
                    </div>
                  </div>
                  {undated > 0 && (
                    <button
                      type="button"
                      onClick={() => props.onSelect({ memberId, bucketKey: UNDATED })}
                      className="flex-shrink-0 rounded-md bg-layer-2 px-2 py-1 text-caption-sm-medium text-secondary"
                    >
                      {undated} no dates
                    </button>
                  )}
                </div>

                {unit === "day" && (
                  <div
                    aria-hidden
                    className="mb-1 grid grid-cols-7 gap-1 text-center text-caption-xs-regular text-placeholder"
                  >
                    {WEEKDAYS.map((day) => (
                      <span key={day.key}>{day.label}</span>
                    ))}
                  </div>
                )}
                <div
                  className={`grid gap-1 ${unit === "day" ? "grid-cols-7" : "grid-cols-4"}`}
                  style={{ gridAutoRows: unit === "day" ? 40 : 46 }}
                >
                  {buckets.map((bucket) => {
                    const cell = memberLoad?.cells[bucket.key];
                    const look = cellLook(cell, dark);
                    const isToday = bucket.start <= today && today <= bucket.end;
                    const weekend = unit === "day" && !isWorkingDay(bucket.start);
                    const isSelected = selected?.memberId === memberId && selected?.bucketKey === bucket.key;
                    const lateCount = cell?.lateIds.length ?? 0;
                    return (
                      <button
                        key={bucket.key}
                        type="button"
                        aria-label={`${props.name(memberId)}, ${bucketTitle(unit, bucket)}: ${
                          look.peak ? `up to ${look.peak} at once` : "free"
                        }${lateCount ? `, ${lateCount} late` : ""}${look.led ? `, leading ${look.led}` : ""}`}
                        onClick={() => props.onSelect(isSelected ? null : { memberId, bucketKey: bucket.key })}
                        className={`relative flex items-center justify-center rounded-md text-body-xs-semibold active:scale-95 ${
                          look.fill ? "" : weekend ? "bg-layer-3" : "bg-layer-1"
                        } ${isSelected ? "ring-2 ring-accent-strong ring-offset-1" : isToday ? "ring-accent-primary ring-2" : ""}`}
                        style={{ backgroundColor: look.fill, color: look.ink }}
                      >
                        <span
                          className={`absolute top-0.5 left-1 leading-none ${look.fill ? "opacity-75" : isToday ? "text-accent-primary" : "text-placeholder"}`}
                          style={{ fontSize: 9 }}
                        >
                          {unit === "day" ? Number(bucket.start.slice(8)) : shortDay(bucket.start)}
                        </span>
                        <span className="mt-1.5">
                          {look.early ? "✓" : ""}
                          {look.peak || ""}
                        </span>
                        {look.led > 0 && (
                          <LeadMark count={look.led} dark={dark} className="absolute right-0.5 bottom-0.5" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
});

function Scale(props: { label: string; colors: readonly string[]; names?: readonly string[] }) {
  return (
    <span className="flex flex-col gap-1">
      <span className="text-secondary">{props.label}</span>
      <span className="flex flex-wrap items-center gap-1.5">
        {props.colors.map((color, index) => (
          <span key={color} className="flex items-center gap-1">
            <span className="inline-block h-3 w-5 rounded-sm border border-subtle" style={{ backgroundColor: color }} />
            {props.names?.[index]}
          </span>
        ))}
      </span>
    </span>
  );
}

function LeadMark(props: { count: number; dark: boolean; className?: string }) {
  const colors = LEAD_COLORS[props.dark ? "dark" : "light"];
  return (
    <span
      aria-hidden
      className={`inline-flex items-center rounded-sm border px-0.5 leading-none ${props.className ?? ""}`}
      style={{ backgroundColor: colors.background, color: colors.color, borderColor: colors.border, fontSize: 9 }}
    >
      L{props.count}
    </span>
  );
}
