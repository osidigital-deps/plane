/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo, useState } from "react";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
// services
import type { TUEntry, TUPerson, TUProject, TUtilisationYear } from "@/services/utilisation.service";
import { utilisationService } from "@/services/utilisation.service";
// local
import { availableHours, defaultForecast, fmtHours, fmtPct, monthCell } from "./utilisation-utils";

type Props = {
  workspaceSlug: string;
  person: TUPerson;
  year: TUtilisationYear;
  months: string[];
  projectsById: Record<string, TUProject>;
  today: Date;
  onChange: () => unknown;
};

const KIND_LABEL = { delivery: "Delivery", presales: "Presales", internal: "Internal" } as const;
const monthLabel = (month: string) =>
  new Date(`${month}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", timeZone: "UTC" });
const errorMessage = (error: unknown) => (error as { error?: string } | undefined)?.error;

/**
 * One person's hours: a row per project, a column per month. A cell saves when you leave it (0 or empty
 * removes it); A/F under it says whether the hours are actual or a forecast. Months they weren't employed are
 * locked.
 */
export function PersonEditor(props: Props) {
  const { workspaceSlug, person, year, months, projectsById, today, onChange } = props;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // forecast flags picked for cells that have no hours yet
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const [extraRows, setExtraRows] = useState<string[]>([]);

  const mine = useMemo(() => year.entries.filter((e) => e.person_id === person.id), [year.entries, person.id]);
  const byCell = useMemo(() => new Map(mine.map((e) => [`${e.project_id}|${e.month}`, e])), [mine]);
  const projectIds = useMemo(() => {
    const ids = new Set([...mine.map((e) => e.project_id), ...extraRows]);
    return year.projects.filter((p) => ids.has(p.id)).map((p) => p.id);
  }, [mine, extraRows, year.projects]);
  const unused = year.projects.filter((p) => !projectIds.includes(p.id));

  const save = async (projectId: string, month: string, hours: number, isForecast: boolean) => {
    try {
      await utilisationService.saveEntry(workspaceSlug, {
        person_id: person.id,
        project_id: projectId,
        month,
        hours,
        is_forecast: isForecast,
      });
    } catch (error) {
      setToast({ type: TOAST_TYPE.ERROR, title: "Could not save the hours", message: errorMessage(error) });
    }
    await onChange();
  };

  // a flag just picked wins until the saved entry agrees with it
  const forecastOf = (key: string, month: string, entry?: TUEntry) =>
    flags[key] ?? entry?.is_forecast ?? defaultForecast(month, today);

  const commit = (projectId: string, month: string) => {
    const key = `${projectId}|${month}`;
    const draft = drafts[key];
    if (draft === undefined) return;
    const entry = byCell.get(key);
    const hours = draft.trim() === "" ? 0 : Number(draft);
    const clear = () => setDrafts(({ [key]: _, ...rest }) => rest);
    if (!Number.isFinite(hours) || hours < 0 || hours > 744) {
      setToast({ type: TOAST_TYPE.ERROR, title: "Hours must be between 0 and 744" });
      clear();
      return;
    }
    if (hours === Number(entry?.hours ?? 0)) return clear();
    // keep what was typed on screen until the saved value comes back
    void save(projectId, month, hours, forecastOf(key, month, entry)).then(clear);
  };

  const toggle = (projectId: string, month: string) => {
    const key = `${projectId}|${month}`;
    const entry = byCell.get(key);
    const next = !forecastOf(key, month, entry);
    setFlags((current) => ({ ...current, [key]: next }));
    const draft = drafts[key];
    // hours just typed (still saving or not yet saved) take the new flag with them
    const hours = draft !== undefined && draft.trim() !== "" ? Number(draft) : Number(entry?.hours ?? 0);
    if (hours > 0 && Number.isFinite(hours)) void save(projectId, month, hours, next);
  };

  const cells = months.map((month) => ({
    month,
    cell: monthCell(person, month, year.entries, projectsById, year.settings),
  }));

  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto">
        <table className="text-caption-sm-regular">
          <thead className="text-tertiary">
            <tr>
              <th className="sticky left-0 z-10 bg-surface-1 px-2 py-1 text-left font-medium">Project</th>
              {months.map((month) => (
                <th key={month} className="w-16 px-1 py-1 text-center font-medium">
                  {monthLabel(month)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {projectIds.map((projectId) => {
              const project = projectsById[projectId];
              return (
                <tr key={projectId}>
                  <td className="sticky left-0 z-10 max-w-48 bg-surface-1 px-2 py-1">
                    <div className="truncate text-caption-md-medium" title={project.name}>
                      {project.name}
                    </div>
                    <div className="text-tertiary">
                      {KIND_LABEL[project.kind]} · {project.billable ? "billable" : "non-billable"}
                    </div>
                  </td>
                  {months.map((month) => {
                    const key = `${projectId}|${month}`;
                    const entry = byCell.get(key);
                    const locked = availableHours(person, month, year.settings.annual_hours) === 0;
                    const forecast = forecastOf(key, month, entry);
                    const value = drafts[key] ?? (entry ? fmtHours(Number(entry.hours)) : "");
                    return (
                      <td key={month} className="px-0.5 py-1 text-center align-top">
                        <input
                          aria-label={`${project.name}, ${monthLabel(month)} hours`}
                          inputMode="decimal"
                          disabled={locked}
                          value={value}
                          placeholder={locked ? "" : "–"}
                          title={locked ? "Not employed this month" : undefined}
                          onChange={(event) => setDrafts((current) => ({ ...current, [key]: event.target.value }))}
                          onBlur={() => commit(projectId, month)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                            if (event.key === "Escape") setDrafts(({ [key]: _, ...rest }) => rest);
                          }}
                          className={`w-14 rounded-sm border px-1 py-0.5 text-center outline-none disabled:cursor-not-allowed disabled:bg-layer-1 ${
                            forecast && !locked ? "border-dashed border-subtle italic" : "border-subtle"
                          } focus:border-accent-strong`}
                        />
                        {!locked && (
                          <button
                            type="button"
                            onClick={() => toggle(projectId, month)}
                            title={forecast ? "Forecast: click to mark as actual" : "Actual: click to mark as forecast"}
                            className={`mt-0.5 block w-full rounded-sm text-caption-sm-medium ${
                              forecast ? "text-tertiary" : "text-accent-primary"
                            } hover:bg-layer-1`}
                          >
                            {forecast ? "F" : "A"}
                          </button>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            <tr className="border-t border-subtle text-secondary">
              <td className="sticky left-0 z-10 bg-surface-1 px-2 py-1 text-caption-md-medium">Billable</td>
              {cells.map(({ month, cell }) => (
                <td
                  key={month}
                  className={`px-1 py-1 text-center tabular-nums ${cell.belowTarget ? "text-warning-primary" : ""}`}
                  title={cell.outside ? undefined : `${fmtHours(cell.billable)} of ${fmtHours(cell.available)} h`}
                >
                  {cell.outside ? "–" : fmtPct(cell.pct)}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-caption-md-regular text-secondary">
        {unused.length > 0 ? (
          <select
            value=""
            aria-label="Add a project row"
            onChange={(event) => event.target.value && setExtraRows((rows) => [...rows, event.target.value])}
            className="rounded-sm border border-subtle bg-surface-1 px-2 py-1"
          >
            <option value="">+ Project…</option>
            {unused.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({KIND_LABEL[p.kind]})
              </option>
            ))}
          </select>
        ) : (
          year.projects.length === 0 && <span>Add projects first (Projects, top right).</span>
        )}
        <span className="text-tertiary">A = actual · F = forecast (dashed)</span>
      </div>
    </div>
  );
}
