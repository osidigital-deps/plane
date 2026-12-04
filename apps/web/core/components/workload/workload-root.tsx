/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo, useRef, useState } from "react";
import { observer } from "mobx-react";
import { useTheme } from "next-themes";
import useSWR from "swr";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { Avatar, CustomSearchSelect } from "@plane/ui";
import { getFileURL } from "@plane/utils";
// hooks
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useMember } from "@/hooks/store/use-member";
import { useUser } from "@/hooks/store/user";
// services
import { workloadService } from "@/services/workload.service";
// local
import type { TBucket, TWorkloadItem, TWorkloadUnit } from "./workload-utils";
import {
  LEVEL_COLORS,
  LEVEL_LABELS,
  bucketLabel,
  bucketTitle,
  buildBuckets,
  computeLoad,
  formatLoad,
  isWorkingDay,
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

const shortDate = (iso: string | null) =>
  iso
    ? new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" })
    : "–";

type TSelection = { memberId: string; bucketKey: string };
type THover = TSelection & { x: number; y: number };

type Props = { workspaceSlug: string };

/** Who is busy or free, across every project of the workspace the viewer can see. */
export const WorkloadRoot = observer(function WorkloadRoot(props: Props) {
  const { workspaceSlug } = props;
  const { getUserDetails } = useMember();
  const { data: currentUser } = useUser();
  const { setPeekIssue } = useIssueDetail();
  const { resolvedTheme } = useTheme();
  const dark = !!resolvedTheme?.includes("dark");
  const today = todayIso();

  const [unit, setUnit] = useState<TWorkloadUnit>(readUnit);
  const [start, setStart] = useState(() => viewStart(readUnit(), today));
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<"busiest" | "name">("busiest");
  const [selected, setSelected] = useState<TSelection | null>(null);
  const [hover, setHover] = useState<THover | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const { data, isLoading } = useSWR(`WORKLOAD_${workspaceSlug}_${projectIds.join(",")}`, () =>
    workloadService.getWorkload(workspaceSlug, projectIds)
  );
  // the project list for the filter comes from the unfiltered call
  const { data: everything } = useSWR(`WORKLOAD_${workspaceSlug}_`, () => workloadService.getWorkload(workspaceSlug));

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

  const name = (id: string) => getUserDetails(id)?.display_name ?? "Former member";
  const people = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const label = (id: string) => getUserDetails(id)?.display_name ?? "";
    const ids = (data?.member_ids ?? []).filter(
      (id) => !needle || (getUserDetails(id)?.display_name ?? "").toLowerCase().includes(needle)
    );
    // a fresh array from filter(), so sorting it in place is safe
    // oxlint-disable-next-line unicorn/no-array-sort
    return ids.sort((a, b) =>
      sort === "busiest"
        ? (load[b]?.average ?? 0) - (load[a]?.average ?? 0) || label(a).localeCompare(label(b))
        : label(a).localeCompare(label(b))
    );
  }, [data, search, sort, load, getUserDetails]);

  const changeUnit = (next: TWorkloadUnit) => {
    setUnit(next);
    saveUnit(next);
    setStart(viewStart(next, today));
    setSelected(null);
  };

  const containsToday = (bucket: TBucket) => bucket.start <= today && today <= bucket.end;
  const cellWidth = CELL_WIDTH[unit];

  const selectedItems: TWorkloadItem[] = useMemo(() => {
    if (!selected) return [];
    const memberLoad = load[selected.memberId];
    const ids =
      selected.bucketKey === UNDATED ? memberLoad?.undatedIds : memberLoad?.cells[selected.bucketKey]?.itemIds;
    return (ids ?? []).map((id) => itemsById.get(id)).filter((item): item is TWorkloadItem => !!item);
  }, [selected, load, itemsById]);
  const selectedBucket = buckets.find((bucket) => bucket.key === selected?.bucketKey);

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
          <label className="flex items-center gap-1 rounded-md border border-subtle px-2 py-1">
            <Search className="size-3.5 text-tertiary" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Find a person"
              aria-label="Find a person"
              className="w-28 bg-transparent text-caption-md-regular outline-none"
            />
          </label>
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
        <span className="text-caption-sm-medium text-secondary">Work items in parallel</span>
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
        <span>
          {unit === "day" ? "Per day." : "Average per working day."} Counts open work items a person is assigned to,
          from start to due date. Done, cancelled and on-hold items don&apos;t count; overdue ones count until today.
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
                  className="sticky top-0 left-0 z-20 border-r border-b border-subtle bg-surface-1 px-3 py-1.5 text-left text-caption-sm-medium text-tertiary"
                  style={{ minWidth: NAME_WIDTH, width: NAME_WIDTH }}
                >
                  Person
                </th>
                <th
                  scope="col"
                  className="sticky top-0 z-10 border-b border-subtle bg-surface-1 px-1 py-1.5 text-center text-caption-sm-medium text-tertiary"
                  title="Average over the columns shown"
                >
                  Avg
                </th>
                {buckets.map((bucket, index) => {
                  const firstOfGroup =
                    index === 0 ||
                    (unit === "day" && bucket.start.endsWith("-01")) ||
                    (unit === "week" && bucket.start.slice(5, 7) !== buckets[index - 1].start.slice(5, 7)) ||
                    (unit === "month" && bucket.start.slice(5, 7) === "01");
                  return (
                    <th
                      key={bucket.key}
                      scope="col"
                      title={bucketTitle(unit, bucket)}
                      className={`font-normal sticky top-0 z-10 border-b border-subtle bg-surface-1 px-0 py-1 text-center ${
                        containsToday(bucket) ? "text-accent-primary" : "text-tertiary"
                      }`}
                      style={{ minWidth: cellWidth, width: cellWidth }}
                    >
                      <div className="h-3.5 text-caption-xs-medium whitespace-nowrap text-secondary">
                        {firstOfGroup && unit === "day"
                          ? new Date(`${bucket.start}T00:00:00Z`).toLocaleDateString(undefined, {
                              month: "short",
                              timeZone: "UTC",
                            })
                          : firstOfGroup && unit === "month"
                            ? bucket.start.slice(0, 4)
                            : ""}
                      </div>
                      <div className={containsToday(bucket) ? "font-semibold" : ""}>{bucketLabel(unit, bucket)}</div>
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
                        <Avatar name={member?.display_name} src={getFileURL(member?.avatar_url ?? "")} size="sm" />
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
                    <td className="border-b border-subtle px-1 text-center text-body-xs-medium text-secondary">
                      {formatLoad(memberLoad?.average ?? 0) || "–"}
                    </td>
                    {buckets.map((bucket) => {
                      const cell = memberLoad?.cells[bucket.key];
                      const level = loadLevel(cell?.load ?? 0);
                      const weekend = unit === "day" && !isWorkingDay(bucket.start);
                      const isSelected = selected?.memberId === memberId && selected?.bucketKey === bucket.key;
                      return (
                        <td key={bucket.key} className={`border-b border-subtle p-px ${weekend ? "bg-layer-1" : ""}`}>
                          <button
                            type="button"
                            aria-label={`${name(memberId)}, ${bucketTitle(unit, bucket)}: ${
                              formatLoad(cell?.load ?? 0) || "no"
                            } work items in parallel`}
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
                            className={`flex h-7 w-full items-center justify-center rounded-sm text-caption-xs-medium ${
                              isSelected ? "ring-2 ring-accent-strong ring-offset-1" : ""
                            } ${containsToday(bucket) && level === 0 ? "bg-accent-primary/5" : ""}`}
                            style={{
                              backgroundColor: level ? LEVEL_COLORS[dark ? "dark" : "light"][level] : undefined,
                              color: level ? (levelTextIsLight(level, dark) ? "#ffffff" : "#10213a") : undefined,
                            }}
                          >
                            {unit === "month" || cellWidth >= 44
                              ? formatLoad(cell?.load ?? 0)
                              : level
                                ? formatLoad(cell?.load ?? 0)
                                : ""}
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
            <div className="mt-1 text-secondary">
              {hoverCell.load > 0
                ? `${formatLoad(hoverCell.load)} in parallel${unit === "day" ? "" : " on average"} · ${
                    hoverCell.itemIds.length
                  } work ${hoverCell.itemIds.length === 1 ? "item" : "items"}`
                : "Free"}
            </div>
            {hoverCell.itemIds.slice(0, 3).map((id) => (
              <div key={id} className="truncate text-tertiary">
                {itemsById.get(id)?.identifier} {itemsById.get(id)?.name}
              </div>
            ))}
            {hoverCell.itemIds.length > 3 && (
              <div className="text-tertiary">and {hoverCell.itemIds.length - 3} more · click to see all</div>
            )}
          </div>
        )}
      </div>

      {/* what is behind the selected cell */}
      {selected && (
        <section className="max-h-[38%] overflow-auto rounded-md border border-subtle">
          <div className="sticky top-0 flex items-center gap-2 border-b border-subtle bg-layer-1 px-3 py-2">
            <span className="text-body-sm-medium">{name(selected.memberId)}</span>
            <span className="text-caption-md-regular text-tertiary">
              {selected.bucketKey === UNDATED
                ? "Open work items with no start or due date"
                : selectedBucket
                  ? bucketTitle(unit, selectedBucket)
                  : ""}
              {" · "}
              {selectedItems.length} work {selectedItems.length === 1 ? "item" : "items"}
            </span>
            <button
              type="button"
              aria-label="Close"
              onClick={() => setSelected(null)}
              className="ml-auto rounded-sm p-0.5 hover:bg-layer-2"
            >
              <X className="size-4" />
            </button>
          </div>
          {selectedItems.length === 0 ? (
            <p className="px-3 py-3 text-body-xs-regular text-tertiary">Free: nothing assigned for this period.</p>
          ) : (
            <table className="w-full text-body-xs-regular">
              <tbody>
                {selectedItems.map((item) => {
                  const overdue = !!item.target_date && item.target_date < today;
                  return (
                    <tr key={item.id} className="border-b border-subtle last:border-b-0">
                      <td className="px-3 py-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setPeekIssue({
                              workspaceSlug,
                              projectId: item.project_id,
                              issueId: item.id,
                              isArchived: false,
                            })
                          }
                          className="flex min-w-0 items-center gap-1.5 text-left hover:underline"
                        >
                          <span className="flex-shrink-0 text-tertiary">{item.identifier}</span>
                          <span className="truncate text-primary">{item.name}</span>
                        </button>
                      </td>
                      <td className="px-2 py-1.5 whitespace-nowrap text-tertiary">
                        {projectsById.get(item.project_id)?.name}
                      </td>
                      <td className="px-2 py-1.5 whitespace-nowrap">
                        <span className="flex items-center gap-1.5">
                          <span className="size-2 rounded-full" style={{ backgroundColor: item.state.color }} />
                          {item.state.name}
                        </span>
                      </td>
                      <td className="px-3 py-1.5 text-right whitespace-nowrap text-tertiary">
                        {shortDate(item.start_date)} →{" "}
                        <span className={overdue ? "text-danger-primary" : ""}>{shortDate(item.target_date)}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
});
