/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { CirclePause, Crown } from "lucide-react";
import type { TTeamMetrics, TTeamMetricsCounts } from "@plane/types";
import { Avatar } from "@plane/ui";
import { getFileURL } from "@plane/utils";
// hooks
import { useMember } from "@/hooks/store/use-member";
import { useProject } from "@/hooks/store/use-project";
// services
import { teamMetricsService } from "@/services/issue/team-metrics.service";
// local
import { TEAM_METRICS_WINDOWS, daysAgo, dueSplit, formatRate, isJuggling } from "./team-metrics-utils";

const CHART_HEIGHT = 96;
const SERIES = [
  { key: "incoming", label: "Came in", color: "#3E63DD" },
  { key: "completed", label: "Completed", color: "#46A758" },
  { key: "delayed", label: "Delayed", color: "#E5484D" },
  { key: "holds", label: "Put on hold", color: "#8B5CF6" },
] as const;

type Props = { workspaceSlug: string; projectId: string };

export const TeamMetricsPage = observer(function TeamMetricsPage(props: Props) {
  const { workspaceSlug, projectId } = props;
  const [days, setDays] = useState<number>(30);
  const [leadId, setLeadId] = useState<string | null>(null);
  const { getUserDetails } = useMember();
  const { getProjectById } = useProject();
  const project = getProjectById(projectId);

  const { data, error } = useSWR<TTeamMetrics>(
    `TEAM_METRICS_${workspaceSlug}_${projectId}_${days}_${leadId ?? "all"}`,
    () => teamMetricsService.getMetrics(workspaceSlug, projectId, days, leadId ?? undefined),
    { revalidateOnFocus: false }
  );

  const person = (id: string | null, fallback: string) => {
    if (!id) return <span className="text-tertiary">{fallback}</span>;
    const member = getUserDetails(id);
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <Avatar name={member?.display_name} src={getFileURL(member?.avatar_url ?? "")} size="sm" />
        <span className="truncate">{member?.display_name ?? "Former member"}</span>
      </span>
    );
  };

  const maxWeekly = Math.max(
    1,
    ...(data?.weekly.flatMap((week) => [week.incoming, week.completed, week.delayed, week.holds]) ?? [1])
  );

  return (
    <div className="mx-auto w-full max-w-6xl px-page-x py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-h5-semibold text-primary">Team pulse</h1>
          <p className="text-caption-md-regular text-tertiary">
            What came in, what shipped, what slipped, and what was pushed aside for something more urgent.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {leadId && (
            <button
              type="button"
              onClick={() => setLeadId(null)}
              className="flex items-center gap-1 rounded-md border border-accent-strong px-2 py-1 text-caption-md-medium text-primary"
            >
              <Crown className="text-amber-500 size-3.5" />
              {getUserDetails(leadId)?.display_name ?? "Lead"} ✕
            </button>
          )}
          <div className="flex gap-1" role="group" aria-label="Time window">
            {TEAM_METRICS_WINDOWS.map((window) => (
              <button
                key={window}
                type="button"
                onClick={() => setDays(window)}
                aria-pressed={days === window}
                className={`rounded-md border px-3 py-1 text-caption-md-medium ${
                  days === window ? "border-accent-strong bg-layer-1 text-primary" : "border-subtle text-secondary"
                }`}
              >
                {window} days
              </button>
            ))}
          </div>
        </div>
      </div>

      {error && <p className="mt-4 text-body-sm-regular text-danger-primary">Could not load the metrics.</p>}
      {!data && !error && <p className="mt-4 text-body-sm-regular text-tertiary">Loading...</p>}

      {data && (
        <>
          {!data.hold_state_exists && (
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-subtle p-3 text-caption-md-regular text-secondary">
              <CirclePause className="mt-0.5 size-4 flex-shrink-0 text-[#8B5CF6]" />
              <span>
                {project?.name ?? "This project"} has no &quot;{data.hold_state}&quot; state yet. Use{" "}
                <b>Put on hold for…</b> in a work item&apos;s sidebar when something more urgent comes up; the state is
                created the first time, and the days spent there stop counting as delay.
              </span>
            </div>
          )}

          <Tiles totals={data.totals} days={data.days} />

          {/* weekly flow */}
          <div className="mt-4 rounded-lg border border-subtle bg-layer-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-body-sm-medium text-primary">Week by week</div>
              <div className="flex flex-wrap gap-3 text-caption-sm-regular text-tertiary">
                {SERIES.map((series) => (
                  <span key={series.key} className="flex items-center gap-1">
                    <span className="size-2 rounded-sm" style={{ backgroundColor: series.color }} />
                    {series.label}
                  </span>
                ))}
              </div>
            </div>
            <div className="mt-3 flex items-end gap-3" style={{ height: CHART_HEIGHT + 32 }}>
              {data.weekly.map((week) => (
                <div key={week.week_start} className="flex flex-1 flex-col items-center justify-end gap-1">
                  <div className="flex w-full items-end justify-center gap-0.5" style={{ height: CHART_HEIGHT }}>
                    {SERIES.map((series) => {
                      const value = week[series.key];
                      return (
                        <div
                          key={series.key}
                          className="w-full max-w-3 rounded-t-sm"
                          style={{
                            height: value ? Math.max(3, Math.round((value / maxWeekly) * CHART_HEIGHT)) : 0,
                            backgroundColor: series.color,
                          }}
                          title={`Week of ${week.week_start}: ${value} ${series.label.toLowerCase()}`}
                        />
                      );
                    })}
                  </div>
                  <span className="text-caption-sm-regular text-tertiary">{week.week_start.slice(5)}</span>
                </div>
              ))}
            </div>
          </div>

          {/* leads */}
          <Section
            title="By lead"
            subtitle="Each lead's work items, whoever they handed them to. Click a lead to focus the page on them."
          >
            <table className="w-full min-w-[860px] text-left text-caption-md-regular">
              <thead className="text-caption-sm-medium text-tertiary">
                <tr className="border-b border-subtle">
                  <th className="py-2 pr-2">Lead</th>
                  <Th title="People with this lead's work items assigned">Team</Th>
                  <Th>Came in</Th>
                  <Th>Done</Th>
                  <Th>Open</Th>
                  <Th title="Due in the window">Due</Th>
                  <Th>On time</Th>
                  <Th title="Late on paper, on time once hold days are added">Re-prioritized</Th>
                  <Th>Delayed</Th>
                  <Th>On-time rate</Th>
                  <Th>On hold</Th>
                  <Th title="Average in progress at once (peak)">Parallel</Th>
                </tr>
              </thead>
              <tbody>
                {data.leads.map((row) => (
                  <tr key={row.lead_id ?? "none"} className="border-b border-subtle last:border-0 hover:bg-layer-1">
                    <td className="py-2 pr-2">
                      {row.lead_id ? (
                        <button type="button" onClick={() => setLeadId(row.lead_id)} className="hover:underline">
                          {person(row.lead_id, "")}
                        </button>
                      ) : (
                        person(null, "No lead set")
                      )}
                    </td>
                    <Td>{row.team_size || "–"}</Td>
                    <Td>{row.incoming}</Td>
                    <Td>{row.completed}</Td>
                    <Td>{row.open}</Td>
                    <Td>{row.due}</Td>
                    <Td>{row.on_time}</Td>
                    <Td className="text-[#8B5CF6]">{row.reprioritized}</Td>
                    <Td className={row.delayed ? "text-danger-primary" : ""}>{row.delayed}</Td>
                    <Td>{formatRate(row.on_time_rate)}</Td>
                    <Td>{row.on_hold_now}</Td>
                    <Td>
                      {row.avg_parallel} ({row.peak_parallel})
                    </Td>
                  </tr>
                ))}
                {data.leads.length === 0 && (
                  <tr>
                    <td colSpan={12} className="py-3 text-tertiary">
                      No work items in this window.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </Section>

          {/* people */}
          <Section
            title="By person"
            subtitle={`How many work items each person had in progress at the same time. A peak of 3 or more is flagged as juggling.`}
          >
            <table className="w-full min-w-[720px] text-left text-caption-md-regular">
              <thead className="text-caption-sm-medium text-tertiary">
                <tr className="border-b border-subtle">
                  <th className="py-2 pr-2">Person</th>
                  <Th>Open</Th>
                  <Th>Done</Th>
                  <Th>Re-prioritized</Th>
                  <Th>Delayed</Th>
                  <Th>Holds</Th>
                  <Th>Days held</Th>
                  <Th title="Average in progress at once while busy">Avg parallel</Th>
                  <Th>Peak</Th>
                </tr>
              </thead>
              <tbody>
                {data.people.map((row) => (
                  <tr key={row.assignee_id} className="border-b border-subtle last:border-0 hover:bg-layer-1">
                    <td className="py-2 pr-2">{person(row.assignee_id, "")}</td>
                    <Td>{row.open}</Td>
                    <Td>{row.completed}</Td>
                    <Td className="text-[#8B5CF6]">{row.reprioritized}</Td>
                    <Td className={row.delayed ? "text-danger-primary" : ""}>{row.delayed}</Td>
                    <Td>{row.holds}</Td>
                    <Td>{row.held_days}</Td>
                    <Td>{row.avg_parallel}</Td>
                    <Td>
                      <span className="inline-flex items-center gap-1">
                        {row.peak_parallel}
                        {isJuggling(row.peak_parallel) && (
                          <span className="rounded-sm bg-warning-subtle px-1 text-caption-xs-medium text-warning-primary">
                            juggling
                          </span>
                        )}
                      </span>
                    </Td>
                  </tr>
                ))}
                {data.people.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-3 text-tertiary">
                      No assigned work items in this window.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </Section>

          {/* holds */}
          <Section
            title="What got pushed aside"
            subtitle="Every hold started in the window, and the work item that took priority."
          >
            <table className="w-full min-w-[720px] text-left text-caption-md-regular">
              <thead className="text-caption-sm-medium text-tertiary">
                <tr className="border-b border-subtle">
                  <th className="py-2 pr-2">Work item</th>
                  <th className="py-2 pr-2">Paused for</th>
                  <th className="py-2 pr-2">Lead</th>
                  <Th>Paused</Th>
                  <Th>Days</Th>
                </tr>
              </thead>
              <tbody>
                {data.holds.map((hold) => (
                  <tr
                    key={`${hold.issue_id}-${hold.started_at}`}
                    className="border-b border-subtle last:border-0 hover:bg-layer-1"
                  >
                    <td className="max-w-[260px] truncate py-2 pr-2">
                      <a
                        className="hover:underline"
                        href={`/${workspaceSlug}/projects/${projectId}/issues/${hold.issue_id}`}
                      >
                        <span className="text-tertiary">{hold.identifier}</span> {hold.name}
                      </a>
                    </td>
                    <td className="max-w-[260px] truncate py-2 pr-2">
                      {hold.held_for ? (
                        <>
                          <span className="text-tertiary">{hold.held_for.identifier}</span> {hold.held_for.name}
                        </>
                      ) : (
                        <span className="text-tertiary">No reason given</span>
                      )}
                    </td>
                    <td className="py-2 pr-2">{person(hold.lead_id, "–")}</td>
                    <Td>{daysAgo(hold.started_at)}</Td>
                    <Td>
                      {hold.days}
                      {hold.ended_at === null && <span className="ml-1 text-[#8B5CF6]">still held</span>}
                    </Td>
                  </tr>
                ))}
                {data.holds.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-3 text-tertiary">
                      Nothing was put on hold in this window.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </Section>

          <div className="mt-4 rounded-lg border border-subtle p-4 text-caption-md-regular text-secondary">
            <div className="text-body-sm-medium text-primary">How to read this</div>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>
                <b>Delayed</b> means finished (or still open) after its due date, even after the days it spent in &quot;
                {data.hold_state}&quot; are added to that date. <b>Re-prioritized</b> means it only looks late because
                it was paused for something more urgent.
              </li>
              <li>
                <b>Parallel</b> counts work items in a started state at the same moment, per person, while they had
                anything in progress. Work items on hold do not count as in progress.
              </li>
              <li>
                Everything is worked out from work item history, so it is only as good as how consistently states,
                leads, assignees and due dates are kept up to date. People are counted by their current assignments.
              </li>
            </ul>
          </div>
        </>
      )}
    </div>
  );
});

function Tiles({ totals, days }: { totals: TTeamMetricsCounts; days: number }) {
  const split = dueSplit(totals);
  return (
    <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Tile title="Came in" value={totals.incoming} detail={`created in the last ${days} days`} />
      <Tile title="Completed" value={totals.completed} detail={`${totals.open} still open`} />
      <div className="col-span-2 rounded-lg border border-subtle bg-layer-2 p-4">
        <div className="flex items-center justify-between text-caption-md-regular text-tertiary">
          <span>Due in the window</span>
          <span>{totals.due} work items</span>
        </div>
        <div className="mt-2 flex h-3 overflow-hidden rounded-full bg-layer-3">
          {split.map((part) => (
            <div
              key={part.key}
              style={{ width: `${part.percent}%`, backgroundColor: part.color }}
              title={`${part.label}: ${part.count}`}
            />
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-3 text-caption-sm-regular">
          {split.map((part) => (
            <span key={part.key} className="flex items-center gap-1 text-secondary">
              <span className="size-2 rounded-sm" style={{ backgroundColor: part.color }} />
              {part.label} <b className="text-primary">{part.count}</b>
            </span>
          ))}
          {totals.avg_days_late !== null && (
            <span className="text-tertiary">delayed ones ran {totals.avg_days_late} days over on average</span>
          )}
        </div>
      </div>
      <Tile
        title="On hold now"
        value={totals.on_hold_now}
        detail={`${totals.holds} holds started, ${totals.held_days} days held in the window`}
      />
      <Tile
        title="On-time rate"
        value={formatRate(totals.on_time_rate)}
        detail="on time + re-prioritized, out of due"
      />
      <Tile
        title="Work in parallel"
        value={totals.avg_parallel}
        detail={`average per busy person, peak ${totals.peak_parallel} across the team`}
      />
      <Tile
        title="Delayed"
        value={totals.delayed}
        detail={`${totals.reprioritized} more would look late without holds`}
        tone={totals.delayed ? "danger" : undefined}
      />
    </div>
  );
}

function Tile(props: { title: string; value: number | string; detail: string; tone?: "danger" }) {
  return (
    <div className="rounded-lg border border-subtle bg-layer-2 p-4">
      <div className="text-caption-md-regular text-tertiary">{props.title}</div>
      <div className={`mt-1 text-h4-semibold ${props.tone === "danger" ? "text-danger-primary" : "text-primary"}`}>
        {props.value}
      </div>
      <div className="text-caption-sm-regular text-tertiary">{props.detail}</div>
    </div>
  );
}

function Section(props: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="mt-4 rounded-lg border border-subtle bg-layer-2 p-4">
      <div className="text-body-sm-medium text-primary">{props.title}</div>
      <p className="text-caption-sm-regular text-tertiary">{props.subtitle}</p>
      <div className="mt-2 overflow-x-auto">{props.children}</div>
    </div>
  );
}

function Th(props: { children: React.ReactNode; title?: string }) {
  return (
    <th className="px-2 py-2 text-right whitespace-nowrap" title={props.title}>
      {props.children}
    </th>
  );
}

function Td(props: { children: React.ReactNode; className?: string }) {
  return <td className={`px-2 py-2 text-right tabular-nums ${props.className ?? ""}`}>{props.children}</td>;
}
