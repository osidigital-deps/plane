/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { Layers } from "lucide-react";
import { BarChart } from "@plane/propel/charts/bar-chart";
import { Avatar } from "@plane/ui";
import { getFileURL } from "@plane/utils";
// hooks
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useProject } from "@/hooks/store/use-project";
import { useMember } from "@/hooks/store/use-member";
// services
import { timesheetService } from "@/services/timesheet.service";
// local
import { BAND_COLORS } from "../planner/planner-utils";
import { addDays, mondayOf, todayIso } from "./timesheet-utils";

type TRange = "4w" | "8w" | "12w" | "this_month" | "last_month";

const RANGES: { key: TRange; label: string }[] = [
  { key: "4w", label: "Last 4 weeks" },
  { key: "8w", label: "Last 8 weeks" },
  { key: "12w", label: "Last 12 weeks" },
  { key: "this_month", label: "This month" },
  { key: "last_month", label: "Last month" },
];

const rangeDates = (range: TRange, today: string): [string, string] => {
  if (range === "this_month") return [`${today.slice(0, 8)}01`, today];
  if (range === "last_month") {
    const firstThis = `${today.slice(0, 8)}01`;
    const lastPrev = addDays(firstThis, -1);
    return [`${lastPrev.slice(0, 8)}01`, lastPrev];
  }
  const weeks = range === "4w" ? 4 : range === "8w" ? 8 : 12;
  return [addDays(mondayOf(today), -7 * (weeks - 1)), today];
};

const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });

type Props = { workspaceSlug: string; projectId?: string };

export const TimesheetReport = observer(function TimesheetReport(props: Props) {
  const { workspaceSlug, projectId } = props;
  const { getUserDetails } = useMember();
  const { setPeekIssue } = useIssueDetail();
  const { getProjectById } = useProject();
  const [range, setRange] = useState<TRange>("8w");
  const [from, to] = rangeDates(range, todayIso());
  const { data, isLoading } = useSWR(`TIMESHEET_REPORT_${workspaceSlug}_${projectId ?? "all"}_${from}_${to}`, () =>
    timesheetService.getReport(workspaceSlug, from, to, { projectId })
  );

  const name = (id: string) => getUserDetails(id)?.display_name ?? "Former member";
  const colorOf = useMemo(() => {
    const ids = (data?.by_member ?? []).map((row) => row.member_id);
    return (id: string) => BAND_COLORS[Math.max(0, ids.indexOf(id)) % BAND_COLORS.length];
  }, [data]);

  const weekly = useMemo(
    () =>
      (data?.by_week ?? []).map((week) => {
        const point: Record<string, string | number> = { key: week.week_start, name: shortDate(week.week_start) };
        for (const member of data?.by_member ?? []) point[member.member_id] = week.by_member[member.member_id] ?? 0;
        return point as { key: string; name: string };
      }),
    [data]
  );
  const maxEpic = Math.max(1, ...(data?.by_epic ?? []).map((row) => row.hours));
  const maxActivity = Math.max(1, ...(data?.by_activity ?? []).map((row) => row.hours));
  const maxProject = Math.max(1, ...(data?.by_project ?? []).map((row) => row.hours));
  const maxPerson = Math.max(1, ...(data?.by_member ?? []).map((row) => row.hours));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex overflow-hidden rounded-md border border-subtle" role="group" aria-label="Period">
          {RANGES.map((option) => (
            <button
              key={option.key}
              type="button"
              aria-pressed={range === option.key}
              onClick={() => setRange(option.key)}
              className={`px-2 py-1 text-caption-md-medium ${
                range === option.key ? "bg-layer-1 text-primary" : "text-secondary hover:bg-layer-1"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
        <span className="text-caption-md-regular text-tertiary">
          {shortDate(from)} – {shortDate(to)}
          {data?.scope === "member" ? " · your hours only" : ""}
        </span>
      </div>

      {isLoading && !data && <p className="text-body-sm-regular text-tertiary">Loading…</p>}
      {data && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {[
              { label: "Hours logged", value: data.totals.hours },
              { label: "Approved", value: data.totals.approved_hours },
              { label: "Waiting approval", value: data.totals.submitted_hours },
              { label: "Not submitted", value: data.totals.draft_hours },
              { label: "People", value: data.totals.people },
              { label: "Parent items worked on", value: data.totals.epics },
            ].map((tile) => (
              <div key={tile.label} className="rounded-md border border-subtle px-3 py-2">
                <div className="text-caption-sm-medium text-tertiary">{tile.label}</div>
                <div className="text-h4-semibold text-primary">{tile.value}</div>
              </div>
            ))}
          </div>

          {data.totals.hours === 0 ? (
            <p className="rounded-md border border-dashed border-subtle px-3 py-6 text-center text-body-sm-regular text-tertiary">
              No hours logged in this period yet.
            </p>
          ) : (
            <>
              <section className="rounded-md border border-subtle p-3">
                <h4 className="mb-1 text-body-sm-medium">
                  Hours per week{data.scope === "project" ? ", by person" : ""}
                </h4>
                <BarChart
                  className="h-[260px] w-full"
                  margin={{ top: 10, right: 10, bottom: 5, left: 0 }}
                  data={weekly}
                  bars={data.by_member.map((member) => ({
                    key: member.member_id,
                    label: name(member.member_id),
                    stackId: "hours",
                    fill: colorOf(member.member_id),
                    textClassName: "",
                    showPercentage: false,
                    showTopBorderRadius: () => false,
                    showBottomBorderRadius: () => false,
                  }))}
                  xAxis={{ key: "name", label: "" }}
                  yAxis={{ key: "hours", label: "Hours", allowDecimals: true }}
                  barSize={28}
                  legend={{ align: "center", verticalAlign: "bottom", layout: "horizontal" }}
                />
              </section>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <section className="rounded-md border border-subtle p-3">
                  <h4 className="mb-2 text-body-sm-medium">Effort by parent item</h4>
                  <ul className="flex flex-col gap-2">
                    {data.by_epic.map((row) => (
                      <li key={row.epic?.id ?? "none"} className="flex flex-col gap-1">
                        <div className="flex items-center gap-2 text-body-xs-regular">
                          {row.epic ? (
                            <button
                              type="button"
                              className="flex min-w-0 items-center gap-1.5 hover:underline"
                              onClick={() =>
                                setPeekIssue({
                                  workspaceSlug,
                                  projectId: row.epic!.project_id ?? projectId ?? "",
                                  issueId: row.epic!.id,
                                  isArchived: false,
                                })
                              }
                            >
                              <Layers className="size-3.5 flex-shrink-0 text-secondary" />
                              <span className="text-tertiary">{row.epic.identifier}</span>
                              <span className="truncate">{row.epic.name}</span>
                            </button>
                          ) : (
                            <span className="text-tertiary">No parent</span>
                          )}
                          <span className="ml-auto flex-shrink-0 text-tertiary">
                            {row.people} {row.people === 1 ? "person" : "people"} · {row.work_items} items
                          </span>
                          <span className="w-14 flex-shrink-0 text-right font-medium">{row.hours}h</span>
                        </div>
                        <div className="h-1.5 rounded-full bg-layer-2">
                          <div
                            className="h-full rounded-full bg-accent-primary"
                            style={{ width: `${(row.hours / maxEpic) * 100}%`, opacity: row.epic ? 1 : 0.4 }}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>

                {data.by_activity.some((row) => row.activity) && (
                  <section className="rounded-md border border-subtle p-3">
                    <h4 className="mb-2 text-body-sm-medium">Hours by activity</h4>
                    <ul className="flex flex-col gap-2">
                      {data.by_activity.map((row) => (
                        <li key={row.activity ?? "none"} className="flex flex-col gap-1">
                          <div className="flex items-center gap-2 text-body-xs-regular">
                            <span className={row.activity ? "truncate" : "truncate text-tertiary"}>
                              {row.activity ?? "No activity"}
                            </span>
                            <span className="ml-auto flex-shrink-0 text-tertiary">
                              {row.people} {row.people === 1 ? "person" : "people"} ·{" "}
                              {Math.round((row.hours / Math.max(data.totals.hours, 0.01)) * 100)}%
                            </span>
                            <span className="w-14 flex-shrink-0 text-right font-medium">{row.hours}h</span>
                          </div>
                          <div className="h-1.5 rounded-full bg-layer-2">
                            <div
                              className="h-full rounded-full bg-accent-primary"
                              style={{ width: `${(row.hours / maxActivity) * 100}%`, opacity: row.activity ? 1 : 0.4 }}
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                {!projectId && data.by_project.length > 1 && (
                  <section className="rounded-md border border-subtle p-3">
                    <h4 className="mb-2 text-body-sm-medium">Hours by project</h4>
                    <ul className="flex flex-col gap-2">
                      {data.by_project.map((row) => (
                        <li key={row.project_id} className="flex flex-col gap-1">
                          <div className="flex items-center gap-2 text-body-xs-regular">
                            <span className="truncate">{getProjectById(row.project_id)?.name ?? "Project"}</span>
                            <span className="ml-auto w-14 flex-shrink-0 text-right font-medium">{row.hours}h</span>
                          </div>
                          <div className="h-1.5 rounded-full bg-layer-2">
                            <div
                              className="h-full rounded-full bg-accent-primary"
                              style={{ width: `${(row.hours / maxProject) * 100}%` }}
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                <section className="rounded-md border border-subtle p-3">
                  <h4 className="mb-2 text-body-sm-medium">People</h4>
                  <table className="w-full text-body-xs-regular">
                    <thead>
                      <tr className="text-caption-sm-medium text-tertiary">
                        <th className="pb-1 text-left font-medium">Person</th>
                        <th className="pb-1 text-right font-medium">Total</th>
                        <th className="pb-1 text-right font-medium">Approved</th>
                        <th className="pb-1 text-right font-medium">Waiting</th>
                        <th className="pb-1 text-right font-medium">Draft</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.by_member.map((row) => {
                        const member = getUserDetails(row.member_id);
                        return (
                          <tr key={row.member_id} className="border-t border-subtle">
                            <td className="py-1.5">
                              <span className="flex items-center gap-1.5">
                                <span
                                  className="size-2 rounded-full"
                                  style={{ backgroundColor: colorOf(row.member_id) }}
                                />
                                <Avatar
                                  name={member?.display_name}
                                  src={getFileURL(member?.avatar_url ?? "")}
                                  size="sm"
                                />
                                <span className="truncate">{name(row.member_id)}</span>
                              </span>
                              <div className="mt-1 h-1 rounded-full bg-layer-2">
                                <div
                                  className="h-full rounded-full"
                                  style={{
                                    width: `${(row.hours / maxPerson) * 100}%`,
                                    backgroundColor: colorOf(row.member_id),
                                  }}
                                />
                              </div>
                            </td>
                            <td className="py-1.5 text-right font-medium">{row.hours}h</td>
                            <td className="py-1.5 text-right text-success-primary">{row.approved_hours || "–"}</td>
                            <td className="py-1.5 text-right text-accent-primary">{row.submitted_hours || "–"}</td>
                            <td className="py-1.5 text-right text-tertiary">{row.draft_hours || "–"}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </section>
              </div>

              <section className="rounded-md border border-subtle p-3">
                <h4 className="mb-2 text-body-sm-medium">Where the time went</h4>
                <table className="w-full text-body-xs-regular">
                  <thead>
                    <tr className="text-caption-sm-medium text-tertiary">
                      <th className="pb-1 text-left font-medium">Work item</th>
                      <th className="pb-1 text-left font-medium">Parent</th>
                      <th className="pb-1 text-right font-medium">People</th>
                      <th className="pb-1 text-right font-medium">Hours</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.by_work_item.map((row) => {
                      const epic = data.by_epic.find((e) => e.epic?.id === row.epic_id)?.epic;
                      return (
                        <tr key={row.id} className="border-t border-subtle">
                          <td className="max-w-[360px] py-1.5">
                            <button
                              type="button"
                              className="flex min-w-0 items-center gap-1.5 text-left hover:underline"
                              onClick={() =>
                                setPeekIssue({
                                  workspaceSlug,
                                  projectId: row.project_id ?? projectId ?? "",
                                  issueId: row.id,
                                  isArchived: false,
                                })
                              }
                            >
                              <span className="text-tertiary">{row.identifier}</span>
                              <span className="truncate">{row.name}</span>
                            </button>
                          </td>
                          <td className="max-w-[200px] truncate py-1.5 text-tertiary">
                            {epic && epic.id !== row.id ? epic.name : "–"}
                          </td>
                          <td className="py-1.5 text-right">{row.people}</td>
                          <td className="py-1.5 text-right font-medium">{row.hours}h</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
});
