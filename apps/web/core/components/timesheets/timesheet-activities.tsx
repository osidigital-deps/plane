/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { Button } from "@plane/propel/button";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
// services
import type { TActivity } from "@/services/timesheet.service";
import { timesheetService } from "@/services/timesheet.service";

type Props = { workspaceSlug: string; projectId: string; isAdmin: boolean };

const errorMessage = (error: unknown) => (error as { error?: string } | undefined)?.error;

/**
 * The project's activities: what part of the work hours went to (Discovery, Proposal, POC …). When a project has
 * any, every hour logged on its work items names one, and the reports split time by them.
 */
export const TimesheetActivities = observer(function TimesheetActivities(props: Props) {
  const { workspaceSlug, projectId, isAdmin } = props;
  const { data, mutate, isLoading } = useSWR(`TIMESHEET_ACTIVITIES_${projectId}`, () =>
    timesheetService.getActivities(workspaceSlug, projectId)
  );
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<TActivity[]>, failure: string) => {
    setBusy(true);
    try {
      await mutate(await action(), { revalidate: false });
      return true;
    } catch (error) {
      setToast({ type: TOAST_TYPE.ERROR, title: failure, message: errorMessage(error) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    const value = name.trim();
    if (!value) return;
    if (await run(() => timesheetService.addActivities(workspaceSlug, projectId, { name: value }), "Could not add it"))
      setName("");
  };

  const move = (index: number, direction: -1 | 1) => {
    const rows = data ?? [];
    const target = rows[index + direction];
    const row = rows[index];
    if (!row || !target) return;
    // land just past the neighbour, halfway to the one after it
    const beyond = rows[index + direction * 2];
    const sortOrder = beyond ? (target.sort_order + beyond.sort_order) / 2 : target.sort_order + direction * 1000;
    void run(
      () => timesheetService.updateActivity(workspaceSlug, projectId, row.id, { sort_order: sortOrder }),
      "Could not move it"
    );
  };

  const rows = data ?? [];
  const active = rows.filter((row) => row.is_active);

  return (
    <div className="flex max-w-[640px] flex-col gap-3">
      <div>
        <h3 className="text-body-md-medium">Activities</h3>
        <p className="text-body-xs-regular text-secondary">
          {active.length
            ? "Everyone logging hours on this project picks one of these, so reports show where the time went."
            : "Add activities to see where time goes on this project, for example Discovery, Proposal or POC. Without any, hours are logged against work items only."}
        </p>
      </div>

      {isLoading && !data && <p className="text-body-xs-regular text-tertiary">Loading…</p>}

      {rows.length > 0 && (
        <ul className="divide-y divide-subtle rounded-md border border-subtle">
          {rows.map((row, index) => (
            <li key={row.id} className="flex items-center gap-2 px-3 py-1.5 text-body-xs-regular">
              <span className={row.is_active ? "text-primary" : "text-tertiary line-through"}>{row.name}</span>
              {row.in_use && <span className="text-caption-sm-regular text-tertiary">has hours</span>}
              {isAdmin && (
                <span className="ml-auto flex items-center gap-1">
                  {!row.is_active && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () => timesheetService.updateActivity(workspaceSlug, projectId, row.id, { is_active: true }),
                          "Could not turn it back on"
                        )
                      }
                    >
                      Turn on
                    </Button>
                  )}
                  <button
                    type="button"
                    aria-label={`Move ${row.name} up`}
                    disabled={busy || index === 0}
                    onClick={() => move(index, -1)}
                    className="rounded-sm p-1 text-secondary hover:bg-layer-1 disabled:opacity-30"
                  >
                    <ArrowUp className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${row.name} down`}
                    disabled={busy || index === rows.length - 1}
                    onClick={() => move(index, 1)}
                    className="rounded-sm p-1 text-secondary hover:bg-layer-1 disabled:opacity-30"
                  >
                    <ArrowDown className="size-3.5" />
                  </button>
                  {row.is_active && (
                    <button
                      type="button"
                      aria-label={row.in_use ? `Turn off ${row.name}` : `Remove ${row.name}`}
                      title={row.in_use ? "It has hours, so it is turned off rather than removed" : "Remove"}
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () => timesheetService.removeActivity(workspaceSlug, projectId, row.id),
                          "Could not remove it"
                        )
                      }
                      className="rounded-sm p-1 text-secondary hover:bg-layer-1 hover:text-danger-primary"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {isAdmin && (
        <div className="flex flex-wrap items-center gap-2">
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void add();
            }}
          >
            <input
              aria-label="New activity"
              value={name}
              maxLength={255}
              placeholder="New activity"
              onChange={(event) => setName(event.target.value)}
              className="w-56 rounded-md border-[0.5px] border-subtle bg-surface-1 px-2 py-1 text-13 outline-none focus:border-accent-strong"
            />
            <Button size="sm" variant="secondary" type="submit" disabled={busy || !name.trim()}>
              Add
            </Button>
          </form>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void run(
                () => timesheetService.addActivities(workspaceSlug, projectId, { preset: "presales" }),
                "Could not add the presales set"
              )
            }
          >
            Add the presales set
          </Button>
        </div>
      )}
      {!isAdmin && <p className="text-caption-sm-regular text-tertiary">Project admins manage this list.</p>}
    </div>
  );
});
