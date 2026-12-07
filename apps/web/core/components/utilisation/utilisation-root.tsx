/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { ChevronLeft, ChevronRight, FolderKanban, Settings2 } from "lucide-react";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
// services
import type { TUProject, TUSettings } from "@/services/utilisation.service";
import { utilisationService } from "@/services/utilisation.service";
// local
import { MonthView } from "./month-view";
import { PeopleTable } from "./people-table";
import { ProjectsDialog } from "./projects-dialog";
import { fyLabel, fyMonths, fyOf } from "./utilisation-utils";

type TTab = "people" | "month";

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export const errorMessage = (error: unknown) => (error as { error?: string } | undefined)?.error;

/** Team utilisation: each person's billability over the financial year, against their own target. */
export const UtilisationRoot = observer(function UtilisationRoot({ workspaceSlug }: { workspaceSlug: string }) {
  const [fy, setFy] = useState<number | undefined>(undefined);
  const [tab, setTab] = useState<TTab>("people");
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const today = useMemo(() => new Date(), []);

  const { data, error, isLoading, mutate } = useSWR(`UTILISATION_${workspaceSlug}_${fy ?? "current"}`, () =>
    utilisationService.getYear(workspaceSlug, fy)
  );

  const months = useMemo(() => (data ? fyMonths(data.fy, data.settings.fy_start_month) : []), [data]);
  const projectsById = useMemo(
    () => Object.fromEntries((data?.projects ?? []).map((p) => [p.id, p])) as Record<string, TUProject>,
    [data]
  );

  if (error)
    return (
      <div className="p-8 text-body-sm-regular text-secondary">
        {(error as { error?: string } | undefined)?.error?.includes("permission") || !errorMessage(error)
          ? "Only workspace admins can see team utilisation."
          : errorMessage(error)}
      </div>
    );
  if (isLoading || !data) return <div className="p-8 text-body-sm-regular text-tertiary">Loading…</div>;

  const saveSettings = async (patch: Partial<TUSettings>) => {
    try {
      await utilisationService.patchSettings(workspaceSlug, patch);
      // the year we're looking at may now cover different months: reopen the current one
      if (patch.fy_start_month) setFy(fyOf(today, patch.fy_start_month));
      await mutate();
    } catch (err) {
      setToast({ type: TOAST_TYPE.ERROR, title: "Could not save the settings", message: errorMessage(err) });
      setRevision((r) => r + 1);
    }
  };

  const tabButton = (key: TTab, label: string) => (
    <button
      type="button"
      onClick={() => setTab(key)}
      className={`rounded-md px-3 py-1 text-caption-md-medium ${
        tab === key ? "bg-layer-2 text-primary" : "text-secondary hover:bg-layer-1"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Previous year"
            onClick={() => setFy(data.fy - 1)}
            className="rounded-sm p-1 hover:bg-layer-1"
          >
            <ChevronLeft className="size-4" />
          </button>
          <span className="min-w-24 text-center text-body-sm-medium">
            {fyLabel(data.fy, data.settings.fy_start_month)}
          </span>
          <button
            type="button"
            aria-label="Next year"
            onClick={() => setFy(data.fy + 1)}
            className="rounded-sm p-1 hover:bg-layer-1"
          >
            <ChevronRight className="size-4" />
          </button>
        </div>
        <div className="flex items-center gap-1 rounded-md border border-subtle p-0.5">
          {tabButton("people", "People")}
          {tabButton("month", "Month view")}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => setProjectsOpen(true)}
            className="flex items-center gap-1.5 rounded-md border border-subtle px-2 py-1 text-caption-md-medium text-secondary hover:bg-layer-1"
          >
            <FolderKanban className="size-3.5" />
            Projects ({data.projects.length})
          </button>
          <details className="relative">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-md border border-subtle px-2 py-1 text-caption-md-medium text-secondary hover:bg-layer-1">
              <Settings2 className="size-3.5" />
              Year
            </summary>
            <div className="absolute top-full right-0 z-30 mt-1 flex w-64 flex-col gap-3 rounded-md border border-subtle bg-surface-1 p-3 shadow-raised-200">
              <label className="flex flex-col gap-1 text-caption-md-regular text-secondary">
                Working hours in a full year
                <input
                  key={`${data.settings.annual_hours}-${revision}`}
                  type="number"
                  min={1}
                  defaultValue={data.settings.annual_hours}
                  onBlur={(event) => {
                    const value = Number(event.target.value);
                    if (value > 0 && value !== data.settings.annual_hours) void saveSettings({ annual_hours: value });
                  }}
                  className="rounded-sm border border-subtle bg-transparent px-2 py-1 text-primary"
                />
              </label>
              <label className="flex flex-col gap-1 text-caption-md-regular text-secondary">
                Most hours in a month (fully utilised)
                <input
                  key={`${data.settings.monthly_cap_hours}-${revision}`}
                  type="number"
                  min={1}
                  max={744}
                  defaultValue={data.settings.monthly_cap_hours}
                  onBlur={(event) => {
                    const value = Number(event.target.value);
                    if (value > 0 && value !== data.settings.monthly_cap_hours)
                      void saveSettings({ monthly_cap_hours: value });
                  }}
                  className="rounded-sm border border-subtle bg-transparent px-2 py-1 text-primary"
                />
              </label>
              <label className="flex flex-col gap-1 text-caption-md-regular text-secondary">
                Financial year starts in
                <select
                  value={data.settings.fy_start_month}
                  onChange={(event) => void saveSettings({ fy_start_month: Number(event.target.value) })}
                  className="rounded-sm border border-subtle bg-surface-1 px-2 py-1 text-primary"
                >
                  {MONTH_NAMES.map((name, index) => (
                    <option key={name} value={index + 1}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </details>
        </div>
      </div>

      {tab === "people" ? (
        <PeopleTable
          workspaceSlug={workspaceSlug}
          year={data}
          months={months}
          projectsById={projectsById}
          today={today}
          onChange={() => mutate()}
        />
      ) : (
        <MonthView year={data} months={months} projectsById={projectsById} today={today} />
      )}

      <ProjectsDialog
        workspaceSlug={workspaceSlug}
        isOpen={projectsOpen}
        projects={data.projects}
        onClose={() => setProjectsOpen(false)}
        onChange={() => void mutate()}
      />
    </div>
  );
});
