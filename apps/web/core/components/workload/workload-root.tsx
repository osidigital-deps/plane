/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { observer } from "mobx-react";
import { useTheme } from "next-themes";
import useSWR from "swr";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Avatar, CustomSearchSelect } from "@plane/ui";
import { getFileURL } from "@plane/utils";
// hooks
import { useMember } from "@/hooks/store/use-member";
import { useUser } from "@/hooks/store/user";
// services
import { workloadService } from "@/services/workload.service";
// local
import { WorkloadPanel } from "./workload-panel";
// local
import type { TBucket, TWorkloadItem, TWorkloadUnit } from "./workload-utils";
import {
  EARLY_COLORS,
  EARLY_LABELS,
  LATE_COLORS,
  LATE_LABELS,
  LEAD_COLORS,
  LEVEL_COLORS,
  LEVEL_LABELS,
  addDays,
  bucketLabel,
  bucketTitle,
  buildBuckets,
  computeLoad,
  dayStrip,
  daysEarly,
  daysLate,
  defaultStartFor,
  earlyLevel,
  explainCell,
  explainEarly,
  explainLate,
  groupBuckets,
  isWorkingDay,
  lateLevel,
  lateTextIsLight,
  levelTextIsLight,
  loadLevel,
  shiftStart,
  todayIso,
  viewStart,
} from "./workload-utils";

const UNITS: { key: TWorkloadUnit; label: string }[] = [
  { key: "day", label: "Days" },
  { key: "week", label: "Weeks" },
  { key: "month", label: "Months" },
];

const CELL_WIDTH: Record<TWorkloadUnit, number> = { day: 30, week: 44, month: 60 };
const NAME_WIDTH = 220;
const TODAY_WIDTH = 64;
const UNIT_KEY = "workload_unit";
const UNDATED = "undated";

const readUnit = (): TWorkloadUnit => {
  try {
    const saved = window.localStorage.getItem(UNIT_KEY);
    return saved === "day" || saved === "month" ? saved : "week";
  } catch {
    return "week";
  }
};

const saveUnit = (unit: TWorkloadUnit) => {
  try {
    window.localStorage.setItem(UNIT_KEY, unit);
  } catch {
    // private window: the view just isn't remembered
  }
};

/** The people picked in the People filter, per workspace; none picked means everyone. */
const peopleKey = (workspaceSlug: string) => `workload_people_${workspaceSlug}`;

const readPeople = (workspaceSlug: string): string[] => {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(peopleKey(workspaceSlug)) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
};

const savePeople = (workspaceSlug: string, ids: string[]) => {
  try {
    window.localStorage.setItem(peopleKey(workspaceSlug), JSON.stringify(ids));
  } catch {
    // private window: the choice just isn't remembered
  }
};

type TSelection = { memberId: string; bucketKey: string };

/** "L2": work items a person leads but isn't doing, apart from the load. */
function LeadBadge(props: { count: number; dark: boolean; className?: string }) {
  const colors = LEAD_COLORS[props.dark ? "dark" : "light"];
  return (
    <span
      aria-hidden
      className={`inline-flex items-center rounded-sm border px-0.5 text-caption-xs-medium leading-none ${props.className ?? ""}`}
      style={{ backgroundColor: colors.background, color: colors.color, borderColor: colors.border, fontSize: 10 }}
    >
      L{props.count}
    </span>
  );
}
type THover = TSelection & { x: number; y: number };

type Props = { workspaceSlug: string };

/** Who is busy or free, across every project of the workspace the viewer can see. */
export const WorkloadRoot = observer(function WorkloadRoot(props: Props) {
  const { workspaceSlug } = props;
  const { getUserDetails } = useMember();
  const { data: currentUser } = useUser();
  const { resolvedTheme } = useTheme();
  const dark = !!resolvedTheme?.includes("dark");
  const today = todayIso();

  const [unit, setUnit] = useState<TWorkloadUnit>(readUnit);
  const [start, setStart] = useState(() => viewStart(readUnit(), today));
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [peopleIds, setPeopleIds] = useState<string[]>(() => readPeople(workspaceSlug));
  const [sort, setSort] = useState<"busiest" | "name">("busiest");
  const [selected, setSelected] = useState<TSelection | null>(null);
  const [hover, setHover] = useState<THover | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  // the columns share whatever width the grid has, so a short range fills the page instead of huddling left
  const [gridWidth, setGridWidth] = useState(0);
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const resize = new ResizeObserver(([entry]) => setGridWidth(entry.contentRect.width));
    resize.observe(grid);
    return () => resize.disconnect();
  }, []);

  const { data, isLoading, mutate } = useSWR(`WORKLOAD_${workspaceSlug}_${projectIds.join(",")}`, () =>
    workloadService.getWorkload(workspaceSlug, projectIds)
  );
  // the project list for the filter comes from the unfiltered call
  const { data: everything, mutate: mutateEverything } = useSWR(`WORKLOAD_${workspaceSlug}_`, () =>
    workloadService.getWorkload(workspaceSlug)
  );

  const buckets = useMemo(() => buildBuckets(unit, start), [unit, start]);
  const load = useMemo(
    () => (data ? computeLoad(data.items, data.member_ids, buckets, today) : {}),
    [data, buckets, today]
  );
  const itemsById = useMemo(() => new Map((data?.items ?? []).map((item) => [item.id, item])), [data]);
  const projectsById = useMemo(
    () => new Map((everything?.projects ?? data?.projects ?? []).map((project) => [project.id, project])),
    [everything, data]
  );

  // people who just joined (e.g. a project moved in) may not be in the member cache yet
  const sent = useMemo(() => new Map((data?.members ?? []).map((member) => [member.id, member])), [data]);
  const name = (id: string) => getUserDetails(id)?.display_name ?? sent.get(id)?.display_name ?? "Former member";
  // everyone in the workspace's workload, alphabetical; picks of people no longer there are ignored, and
  // when none of the picks is left the grid shows everyone again
  // a copy, so sorting it in place is safe
  // oxlint-disable-next-line unicorn/no-array-sort
  const allPeople = [...(everything?.member_ids ?? data?.member_ids ?? [])].sort((a, b) =>
    name(a).localeCompare(name(b))
  );
  const pickedPeople = peopleIds.filter((id) => allPeople.includes(id));
  const people = useMemo(() => {
    const label = (id: string) => getUserDetails(id)?.display_name ?? sent.get(id)?.display_name ?? "";
    const ids = (data?.member_ids ?? []).filter((id) => pickedPeople.length === 0 || pickedPeople.includes(id));
    // a fresh array from filter(), so sorting it in place is safe
    // busiest: most on today, then the busiest column shown, then most led today
    // oxlint-disable-next-line unicorn/no-array-sort
    return ids.sort((a, b) =>
      sort === "busiest"
        ? (load[b]?.today.doing ?? 0) - (load[a]?.today.doing ?? 0) ||
          (load[b]?.peak ?? 0) - (load[a]?.peak ?? 0) ||
          (load[b]?.today.leading ?? 0) - (load[a]?.today.leading ?? 0) ||
          label(a).localeCompare(label(b))
        : label(a).localeCompare(label(b))
    );
    // pickedPeople is a fresh array each render; its contents are what matter
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [data, pickedPeople.join(","), sort, load, getUserDetails, sent]);

  const changeUnit = (next: TWorkloadUnit) => {
    setUnit(next);
    saveUnit(next);
    setStart(viewStart(next, today));
    setSelected(null);
  };

  const containsToday = (bucket: TBucket) => bucket.start <= today && today <= bucket.end;
  // never narrower than the unit's minimum; the grid scrolls sideways then
  const cellWidth = Math.max(
    CELL_WIDTH[unit],
    Math.floor((gridWidth - NAME_WIDTH - TODAY_WIDTH - 2) / Math.max(buckets.length, 1))
  );
  const groups = useMemo(() => groupBuckets(unit, buckets), [unit, buckets]);
  /** a vertical line where a new week (day view), month (week view) or year (month view) starts */
  const startsGroup = (bucket: TBucket) =>
    bucket.key !== buckets[0]?.key &&
    (unit === "day"
      ? !((new Date(`${bucket.start}T00:00:00Z`).getUTCDay() + 6) % 7)
      : unit === "week"
        ? addDays(bucket.start, 3).slice(0, 7) !== addDays(bucket.start, -4).slice(0, 7)
        : bucket.start.slice(5, 7) === "01");

  const selectedItems: TWorkloadItem[] = useMemo(() => {
    if (!selected) return [];
    const memberLoad = load[selected.memberId];
    const ids =
      selected.bucketKey === UNDATED ? memberLoad?.undatedIds : memberLoad?.cells[selected.bucketKey]?.itemIds;
    return (ids ?? []).map((id) => itemsById.get(id)).filter((item): item is TWorkloadItem => !!item);
  }, [selected, load, itemsById]);
  const selectedBucket = buckets.find((bucket) => bucket.key === selected?.bucketKey);
  const selectedLeading: TWorkloadItem[] = useMemo(() => {
    if (!selected || selected.bucketKey === UNDATED) return [];
    return (load[selected.memberId]?.cells[selected.bucketKey]?.ledIds ?? [])
      .map((id) => itemsById.get(id))
      .filter((item): item is TWorkloadItem => !!item);
  }, [selected, load, itemsById]);

  const peopleOptions = allPeople.map((id) => ({
    value: id,
    query: name(id),
    content: (
      <span className="flex items-center gap-1.5">
        <Avatar
          name={name(id)}
          src={getFileURL(getUserDetails(id)?.avatar_url ?? sent.get(id)?.avatar_url ?? "")}
          size="sm"
        />
        <span className="truncate">
          {name(id)}
          {id === currentUser?.id ? " (you)" : ""}
        </span>
      </span>
    ),
  }));

  const projectOptions = (everything?.projects ?? []).map((project) => ({
    value: project.id,
    query: `${project.identifier} ${project.name}`,
    content: (
      <span className="flex items-center gap-1.5">
        <span className="text-tertiary">{project.identifier}</span>
        <span className="truncate">{project.name}</span>
      </span>
    ),
  }));

  const hoverCell = hover ? load[hover.memberId]?.cells[hover.bucketKey] : undefined;
  const hoverIds = hoverCell ? [...new Set([...hoverCell.lateIds, ...hoverCell.onTimeIds, ...hoverCell.itemIds])] : [];
  const hoverBucket = hover ? buckets.find((bucket) => bucket.key === hover.bucketKey) : undefined;

  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden px-page-x py-4">
      {/* filters, one row */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex overflow-hidden rounded-md border border-subtle" role="group" aria-label="Show by">
          {UNITS.map((option) => (
            <button
              key={option.key}
              type="button"
              aria-pressed={unit === option.key}
              onClick={() => changeUnit(option.key)}
              className={`px-2.5 py-1 text-caption-md-medium ${
                unit === option.key ? "bg-layer-1 text-primary" : "text-secondary hover:bg-layer-1"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="flex items-center overflow-hidden rounded-md border border-subtle">
          <button
            type="button"
            aria-label="Earlier"
            onClick={() => setStart(shiftStart(unit, start, -1))}
            className="px-1.5 py-1 hover:bg-layer-1"
          >
            <ChevronLeft className="size-4" />
          </button>
          <button
            type="button"
            onClick={() => setStart(viewStart(unit, today))}
            className="border-x border-subtle px-2 py-1 text-caption-md-medium hover:bg-layer-1"
          >
            Today
          </button>
          <button
            type="button"
            aria-label="Later"
            onClick={() => setStart(shiftStart(unit, start, 1))}
            className="px-1.5 py-1 hover:bg-layer-1"
          >
            <ChevronRight className="size-4" />
          </button>
        </div>
        <span className="text-body-sm-medium">
          {bucketTitle(unit, buckets[0])} – {bucketTitle(unit, buckets[buckets.length - 1])}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <CustomSearchSelect
            value={projectIds}
            onChange={(value: string[]) => {
              setProjectIds(value);
              setSelected(null);
            }}
            options={projectOptions}
            multiple
            label={
              <span className="text-caption-md-medium text-secondary">
                {projectIds.length === 0
                  ? "All projects"
                  : projectIds.length === 1
                    ? (projectsById.get(projectIds[0])?.name ?? "1 project")
                    : `${projectIds.length} projects`}
              </span>
            }
            buttonClassName="rounded-md border border-subtle px-2 py-1"
            maxHeight="md"
          />
          <CustomSearchSelect
            value={pickedPeople}
            onChange={(value: string[]) => {
              setPeopleIds(value);
              savePeople(workspaceSlug, value);
              setSelected(null);
            }}
            options={peopleOptions}
            multiple
            label={
              <span className="text-caption-md-medium text-secondary">
                {pickedPeople.length === 0
                  ? "Everyone"
                  : pickedPeople.length === 1
                    ? name(pickedPeople[0])
                    : `${pickedPeople.length} people`}
              </span>
            }
            buttonClassName="rounded-md border border-subtle px-2 py-1"
            maxHeight="md"
          />
          <select
            value={sort}
            onChange={(event) => setSort(event.target.value as "busiest" | "name")}
            aria-label="Sort people"
            className="rounded-md border border-subtle bg-transparent px-2 py-1 text-caption-md-medium text-secondary"
          >
            <option value="busiest">Busiest first</option>
            <option value="name">By name</option>
          </select>
        </div>
      </div>

      {/* scale legend */}
      <div className="flex flex-wrap items-center gap-3 text-caption-sm-regular text-tertiary">
        <span className="text-caption-sm-medium text-secondary">Most work items at once</span>
        <span className="flex items-center gap-1">
          {LEVEL_LABELS.map((label, level) => (
            <span key={label} className="flex items-center gap-1 pr-1.5">
              <span
                className="inline-block h-3 w-4 rounded-sm border border-subtle"
                style={{ backgroundColor: LEVEL_COLORS[dark ? "dark" : "light"][level] }}
              />
              {label}
            </span>
          ))}
        </span>
        <span className="text-caption-sm-medium text-secondary">Overdue, working days late</span>
        <span className="flex items-center gap-1">
          {LATE_LABELS.slice(1).map((label, index) => (
            <span key={label} className="flex items-center gap-1 pr-1.5">
              <span
                className="inline-block h-3 w-4 rounded-sm border border-subtle"
                style={{ backgroundColor: LATE_COLORS[dark ? "dark" : "light"][index + 1] }}
              />
              {label}
            </span>
          ))}
        </span>
        <span className="text-caption-sm-medium text-secondary">✓ Done on time, working days early</span>
        <span className="flex items-center gap-1">
          {EARLY_LABELS.slice(1).map((label, index) => (
            <span key={label} className="flex items-center gap-1 pr-1.5">
              <span
                className="inline-block h-3 w-4 rounded-sm border border-subtle"
                style={{ backgroundColor: EARLY_COLORS[dark ? "dark" : "light"][index + 1] }}
              />
              {label}
            </span>
          ))}
        </span>
        <span className="flex items-center gap-1">
          <LeadBadge count={1} dark={dark} />
          leading 1, not doing it
        </span>
        <span>
          {unit === "day"
            ? "Per day."
            : unit === "week"
              ? "The busiest day of the week; the bars under the number are Mon to Fri."
              : "The busiest day of the month."}{" "}
          Counts work items a person is assigned to, from start to due date; finished ones from start to the day they
          were done (last 12 months), unless they never had a start or due date. Cancelled and on-hold items don&apos;t
          count. Overdue work counts until today and turns the cell red, darker the longer it is missed; work finished
          late stays red up to the day it was done. Work finished on or before its due date turns the day it was done
          green, darker the earlier. Work they lead but aren&apos;t doing is counted apart. Click a cell to tick items
          off or add a task.
        </span>
      </div>

      {/* heat map */}
      <div ref={gridRef} className="relative min-h-0 flex-1 overflow-auto rounded-md border border-subtle">
        {isLoading && !data && <p className="p-4 text-body-sm-regular text-tertiary">Loading…</p>}
        {data && people.length === 0 && <p className="p-4 text-body-sm-regular text-tertiary">No one matches.</p>}
        {data && people.length > 0 && (
          <table
            className="border-separate border-spacing-0 text-caption-sm-regular"
            aria-label="Team workload heat map"
          >
            <thead>
              <tr>
                <th
                  scope="col"
                  rowSpan={2}
                  className="sticky top-0 left-0 z-20 border-r border-b border-subtle bg-surface-1 px-3 py-1.5 text-left align-bottom text-caption-sm-medium text-tertiary"
                  style={{ minWidth: NAME_WIDTH, width: NAME_WIDTH }}
                >
                  Person
                </th>
                <th
                  scope="col"
                  rowSpan={2}
                  className="sticky top-0 z-10 border-b border-subtle bg-surface-1 px-1 py-1.5 text-center align-bottom text-caption-sm-medium text-tertiary"
                  style={{ minWidth: TODAY_WIDTH, width: TODAY_WIDTH }}
                  title="Work items running today: doing, and leading (L)"
                >
                  Today
                </th>
                {groups.map((group) => (
                  <th
                    key={group.key}
                    scope="colgroup"
                    colSpan={group.span}
                    className="sticky top-0 z-10 h-6 border-b border-l border-subtle bg-surface-1 px-2 text-left text-caption-sm-medium whitespace-nowrap text-secondary"
                  >
                    {group.label}
                  </th>
                ))}
              </tr>
              <tr>
                {buckets.map((bucket) => {
                  const isToday = containsToday(bucket);
                  const weekend = unit === "day" && !isWorkingDay(bucket.start);
                  return (
                    <th
                      key={bucket.key}
                      scope="col"
                      title={bucketTitle(unit, bucket)}
                      className={`font-normal sticky top-6 z-10 border-b border-subtle px-0 py-1 text-center ${
                        startsGroup(bucket) ? "border-l" : ""
                      } ${isToday ? "bg-accent-primary/10 text-accent-primary" : weekend ? "bg-layer-3 text-placeholder" : "bg-surface-1 text-tertiary"}`}
                      style={{ minWidth: cellWidth, width: cellWidth }}
                    >
                      {unit === "day" && (
                        <div className="text-caption-xs-regular">
                          {new Date(`${bucket.start}T00:00:00Z`).toLocaleDateString(undefined, {
                            weekday: "narrow",
                            timeZone: "UTC",
                          })}
                        </div>
                      )}
                      <div className={isToday ? "font-semibold" : ""}>{bucketLabel(unit, bucket)}</div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {people.map((memberId) => {
                const member = getUserDetails(memberId);
                const memberLoad = load[memberId];
                const undated = memberLoad?.undatedIds.length ?? 0;
                return (
                  <tr key={memberId}>
                    <th
                      scope="row"
                      className="font-normal sticky left-0 z-10 border-r border-b border-subtle bg-surface-1 px-3 py-1 text-left"
                    >
                      <span className="flex items-center gap-1.5">
                        <Avatar
                          name={name(memberId)}
                          src={getFileURL(member?.avatar_url ?? sent.get(memberId)?.avatar_url ?? "")}
                          size="sm"
                        />
                        <span className="truncate text-body-xs-medium text-primary">
                          {name(memberId)}
                          {memberId === currentUser?.id ? " (you)" : ""}
                        </span>
                        {undated > 0 && (
                          <button
                            type="button"
                            onClick={() => setSelected({ memberId, bucketKey: UNDATED })}
                            className="ml-auto flex-shrink-0 rounded-sm bg-layer-2 px-1 text-caption-xs-medium text-secondary hover:underline"
                            title="Open work items with no start or due date"
                          >
                            {undated} no dates
                          </button>
                        )}
                      </span>
                    </th>
                    <td
                      className="border-b border-subtle px-1 text-center text-body-xs-medium text-secondary"
                      title={`Today: doing ${memberLoad?.today.doing ?? 0}${
                        memberLoad?.today.late ? ` (${memberLoad.today.late} overdue)` : ""
                      }, leading ${memberLoad?.today.leading ?? 0}`}
                    >
                      <span className="inline-flex items-center gap-1">
                        <span
                          className={
                            memberLoad?.today.late
                              ? "text-danger-primary"
                              : memberLoad?.today.doing
                                ? "text-primary"
                                : ""
                          }
                        >
                          {memberLoad?.today.doing || (memberLoad?.today.leading ? "" : "–")}
                        </span>
                        {!!memberLoad?.today.leading && <LeadBadge count={memberLoad.today.leading} dark={dark} />}
                      </span>
                    </td>
                    {buckets.map((bucket) => {
                      const cell = memberLoad?.cells[bucket.key];
                      const peak = cell?.peak ?? 0;
                      const led = cell?.ledIds.length ?? 0;
                      const level = loadLevel(peak);
                      // overdue work turns the cell red, darker the longer it has been missed
                      const late = lateLevel(cell?.lateBy ?? 0);
                      const lateCount = cell?.lateIds.length ?? 0;
                      // work finished on time turns it green, darker the earlier; red wins when both are there
                      const onTime = cell?.onTimeIds.length ?? 0;
                      const early = late ? 0 : earlyLevel(onTime ? (cell?.earlyBy ?? 0) : null);
                      const mode = dark ? "dark" : "light";
                      const fill = late
                        ? LATE_COLORS[mode][late]
                        : early
                          ? EARLY_COLORS[mode][early]
                          : level
                            ? LEVEL_COLORS[mode][level]
                            : undefined;
                      const lightText =
                        late || early ? lateTextIsLight(late || early, dark) : levelTextIsLight(level, dark);
                      const ink = late ? "#2b0b08" : early ? "#08240f" : "#10213a";
                      const weekend = unit === "day" && !isWorkingDay(bucket.start);
                      const isSelected = selected?.memberId === memberId && selected?.bucketKey === bucket.key;
                      // day view: weekends grayed out, a line at each Monday; weekdays stay plain
                      const shade = containsToday(bucket) ? "bg-accent-primary/5" : weekend ? "bg-layer-3" : "";
                      return (
                        <td
                          key={bucket.key}
                          className={`border-b border-subtle p-px ${shade} ${startsGroup(bucket) ? "border-l" : ""}`}
                        >
                          <button
                            type="button"
                            aria-label={`${name(memberId)}, ${bucketTitle(unit, bucket)}: ${
                              peak ? `up to ${peak} work ${peak === 1 ? "item" : "items"} at once` : "free"
                            }${lateCount ? `, ${lateCount} late, up to ${cell?.lateBy} working days` : ""}${
                              onTime ? `, ${onTime} done on time` : ""
                            }${led ? `, leading ${led}` : ""}`}
                            onClick={() => setSelected(isSelected ? null : { memberId, bucketKey: bucket.key })}
                            onMouseEnter={(event) => {
                              const box = event.currentTarget.getBoundingClientRect();
                              const frame = gridRef.current?.getBoundingClientRect();
                              const scrollLeft = gridRef.current?.scrollLeft ?? 0;
                              const scrollTop = gridRef.current?.scrollTop ?? 0;
                              setHover({
                                memberId,
                                bucketKey: bucket.key,
                                x: box.left - (frame?.left ?? 0) + scrollLeft + box.width / 2,
                                y: box.bottom - (frame?.top ?? 0) + scrollTop + 4,
                              });
                            }}
                            onMouseLeave={() => setHover(null)}
                            className={`relative flex h-9 w-full items-center justify-center rounded-sm text-caption-xs-medium ${
                              isSelected ? "ring-2 ring-accent-strong ring-offset-1" : ""
                            } ${containsToday(bucket) && level === 0 ? "bg-accent-primary/5" : ""}`}
                            style={{
                              backgroundColor: fill,
                              color: fill ? (lightText ? "#ffffff" : ink) : undefined,
                            }}
                          >
                            {/* with a lead badge in the corner, the number moves left so the two don't touch */}
                            <span className={`${unit === "week" && peak ? "-mt-1" : ""} ${led && peak ? "pr-4" : ""}`}>
                              {/* a check on green, so on time and late differ without colour */}
                              {early ? "✓" : ""}
                              {peak || ""}
                            </span>
                            {!!led && <LeadBadge count={led} dark={dark} className="absolute top-0.5 right-0.5" />}
                            {unit === "week" && cell && peak > 0 && (
                              <span aria-hidden className="absolute inset-x-1 bottom-1 flex h-[5px] items-end gap-px">
                                {dayStrip(cell).map((day) => (
                                  <span
                                    key={day.date}
                                    className="flex-1 rounded-[1px]"
                                    style={{
                                      height: day.height || 1,
                                      backgroundColor: "currentColor",
                                      opacity: day.height ? 0.85 : 0.25,
                                    }}
                                  />
                                ))}
                              </span>
                            )}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {hover && hoverBucket && hoverCell && (
          <div
            role="tooltip"
            className="shadow-md pointer-events-none absolute z-30 w-60 -translate-x-1/2 rounded-md border border-subtle bg-surface-1 px-2.5 py-2 text-caption-sm-regular"
            style={{ left: hover.x, top: hover.y }}
          >
            <div className="text-caption-sm-medium text-primary">{name(hover.memberId)}</div>
            <div className="text-tertiary">{bucketTitle(unit, hoverBucket)}</div>
            <div className="mt-1 text-secondary">{explainCell(unit, hoverCell, hoverBucket)}</div>
            {hoverCell.closedUndatedIds.length > 0 && (
              <div className="text-tertiary">
                and {hoverCell.closedUndatedIds.length} closed with no dates (not counted)
              </div>
            )}
            {hoverCell.lateIds.length > 0 && <div className="text-danger-primary">{explainLate(hoverCell)}</div>}
            {hoverCell.onTimeIds.length > 0 && <div className="text-success-primary">{explainEarly(hoverCell)}</div>}
            {hoverCell.ledIds.length > 0 && (
              <div className="text-secondary">Leading {hoverCell.ledIds.length} (overseeing, not counted)</div>
            )}
            {/* late items first, then the ones finished on time, then the rest; each says how it stands */}
            {hoverIds.slice(0, 3).map((id) => {
              const item = itemsById.get(id);
              if (!item) return null;
              const until = hoverBucket.end < today ? hoverBucket.end : today;
              const early = daysEarly(item);
              const note = item.completed_on
                ? early !== null
                  ? { good: true, text: early === 0 ? "done on the day" : `done ${early}d early` }
                  : item.target_date
                    ? { good: false, text: `done ${daysLate(item.target_date, item.completed_on)}d late` }
                    : { good: true, text: "done" }
                : daysLate(item.target_date, until) > 0
                  ? { good: false, text: `${daysLate(item.target_date, until)}d late` }
                  : null;
              return (
                <div key={id} className="truncate text-tertiary">
                  {note && (
                    <span className={note.good ? "text-success-primary" : "text-danger-primary"}>{note.text} · </span>
                  )}
                  {item.identifier} {item.name}
                </div>
              );
            })}
            {hoverIds.length > 3 && (
              <div className="text-tertiary">and {hoverIds.length - 3} more · click to see all</div>
            )}
          </div>
        )}
      </div>

      {/* what is behind the selected cell: a checklist to tick off and add to */}
      {selected && (
        <WorkloadPanel
          key={`${selected.memberId}_${selected.bucketKey}`}
          workspaceSlug={workspaceSlug}
          memberId={selected.memberId}
          memberName={name(selected.memberId)}
          title={
            selected.bucketKey === UNDATED
              ? "Open work items with no start or due date"
              : selectedBucket
                ? bucketTitle(unit, selectedBucket)
                : ""
          }
          doing={selectedItems}
          leading={selectedLeading}
          projects={everything?.projects ?? data?.projects ?? []}
          defaultStart={selectedBucket ? defaultStartFor(selectedBucket, today) : null}
          today={today}
          onClose={() => setSelected(null)}
          onChanged={() => Promise.all([mutate(), mutateEverything()])}
        />
      )}
    </div>
  );
});
