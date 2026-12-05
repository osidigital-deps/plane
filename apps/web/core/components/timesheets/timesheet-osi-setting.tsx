/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { Button } from "@plane/propel/button";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
// services
import { timesheetService } from "@/services/timesheet.service";

type Props = { workspaceSlug: string; projectId: string; isAdmin: boolean };

/**
 * Where the project's hours go in OSI One, for the AI weekly summary: an OSI project (blank: the default,
 * OSI_DE Practice, for presales) and optionally one OSI task for all of them (blank: from each activity).
 */
export const TimesheetOsiSetting = observer(function TimesheetOsiSetting(props: Props) {
  const { workspaceSlug, projectId, isAdmin } = props;
  const { data, mutate } = useSWR(`TIMESHEET_OSI_${projectId}`, () =>
    timesheetService.getOsiSetting(workspaceSlug, projectId)
  );
  const [osiProject, setOsiProject] = useState("");
  const [osiTask, setOsiTask] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setOsiProject(data?.osi_project ?? "");
    setOsiTask(data?.osi_task ?? "");
  }, [data]);

  const changed = (data?.osi_project ?? "") !== osiProject.trim() || (data?.osi_task ?? "") !== osiTask.trim();
  const save = async () => {
    setSaving(true);
    try {
      await mutate(
        await timesheetService.saveOsiSetting(workspaceSlug, projectId, {
          osi_project: osiProject.trim(),
          osi_task: osiTask.trim(),
        }),
        { revalidate: false }
      );
      setToast({ type: TOAST_TYPE.SUCCESS, title: "Saved" });
    } catch (error) {
      setToast({
        type: TOAST_TYPE.ERROR,
        title: "Could not save it",
        message: (error as { error?: string } | undefined)?.error,
      });
    } finally {
      setSaving(false);
    }
  };

  const input =
    "h-8 w-56 rounded-md border border-subtle bg-transparent px-2 text-body-xs-regular outline-none placeholder:text-placeholder focus:border-accent-strong disabled:opacity-70";

  return (
    <section className="flex flex-col gap-2 rounded-md border border-subtle px-3 py-3">
      <div>
        <h3 className="text-body-sm-medium">OSI One booking</h3>
        <p className="text-caption-sm-regular text-tertiary">
          Where this project&apos;s hours go in the AI weekly summary. Presales leaves both blank and books to{" "}
          {data?.default_osi_project ?? "OSI_DE Practice"}, with the task taken from each activity (POC / demo → POC,
          Meetings → Meeting, the rest → PreSales). A client project names its OSI project and task.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="OSI project"
          className={input}
          value={osiProject}
          placeholder={data?.default_osi_project ?? "OSI_DE Practice"}
          disabled={!isAdmin}
          onChange={(event) => setOsiProject(event.target.value)}
        />
        <input
          aria-label="OSI task"
          className={input}
          value={osiTask}
          placeholder="Task from each activity"
          disabled={!isAdmin}
          onChange={(event) => setOsiTask(event.target.value)}
        />
        {isAdmin && (
          <Button
            size="sm"
            variant="primary"
            onClick={() => void save()}
            loading={saving}
            disabled={!changed || saving}
          >
            Save
          </Button>
        )}
      </div>
    </section>
  );
});
