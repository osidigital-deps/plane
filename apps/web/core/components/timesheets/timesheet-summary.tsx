/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { Check, ChevronLeft, ChevronRight, Copy, Sparkles } from "lucide-react";
import { Button } from "@plane/propel/button";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import { copyTextToClipboard } from "@plane/utils";
// services
import type { TWeekSummary } from "@/services/timesheet.service";
import { timesheetService } from "@/services/timesheet.service";
// local
import { addDays, dayLabel, formatHours, mondayOf, summaryAsText, todayIso, weekLabel } from "./timesheet-utils";

type Props = { workspaceSlug: string; week: string; onWeekChange: (week: string) => void };

/** OSI's tool replaces these with spaces, so they're taken out of anything copied. */
const OSI_FORBIDDEN = /[\\/#~'"]/g;
const forOsi = (text: string) => text.replace(OSI_FORBIDDEN, " ").replace(/\s+/g, " ").trim();

/** A copy button that ticks for a moment once copied. */
function CopyButton(props: { text: string; label: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.label}
      onClick={async () => {
        await copyTextToClipboard(props.text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1200);
      }}
      className={`flex flex-shrink-0 items-center gap-1 rounded-md border border-subtle px-2 py-1 text-caption-sm-medium text-secondary hover:bg-layer-1 ${props.className ?? ""}`}
    >
      {copied ? <Check className="size-3.5 text-success-primary" /> : <Copy className="size-3.5" />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/**
 * The week laid out like OSI's own timesheet tool (OSI One): one row per OSI project and task, hours per day,
 * and the day's public note, written by AI from what was done on each work item. Every note can be tweaked
 * here and copied into OSI One cell by cell.
 */
export const TimesheetSummary = observer(function TimesheetSummary(props: Props) {
  const { workspaceSlug, week, onWeekChange } = props;
  const { data, mutate, isLoading } = useSWR(`TIMESHEET_SUMMARY_${workspaceSlug}_${week}`, () =>
    timesheetService.getSummary(workspaceSlug, week)
  );
  const [writing, setWriting] = useState(false);
  // notes changed on this page, by "<row key>|<day>"; dropped when new notes are written
  const [edits, setEdits] = useState<Record<string, string>>({});

  const noteOf = (rowKey: string, day: string) =>
    edits[`${rowKey}|${day}`] ?? data?.rows.find((row) => row.key === rowKey)?.days[day]?.note ?? "";

  const write = async () => {
    setWriting(true);
    try {
      const summary = await timesheetService.writeSummary(workspaceSlug, week);
      setEdits({});
      await mutate(summary, { revalidate: false });
    } catch (error) {
      const fallback = error as (TWeekSummary & { error?: string }) | undefined;
      if (fallback?.rows) await mutate(fallback, { revalidate: false });
      setToast({
        type: TOAST_TYPE.ERROR,
        title: "AI couldn't write the notes",
        message: fallback?.error ?? "The notes below list the work items instead. Try again in a minute.",
      });
    } finally {
      setWriting(false);
    }
  };

  const total = data?.rows.reduce((sum, row) => sum + row.minutes, 0) ?? 0;
  const written = !!data?.written_by;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center overflow-hidden rounded-md border border-subtle">
          <button
            type="button"
            aria-label="Previous week"
            onClick={() => onWeekChange(addDays(week, -7))}
            className="px-1.5 py-1 hover:bg-layer-1"
          >
            <ChevronLeft className="size-4" />
          </button>
          <button
            type="button"
            onClick={() => onWeekChange(mondayOf(todayIso()))}
            className="border-x border-subtle px-2 py-1 text-caption-md-medium hover:bg-layer-1"
          >
            This week
          </button>
          <button
            type="button"
            aria-label="Next week"
            onClick={() => onWeekChange(addDays(week, 7))}
            className="px-1.5 py-1 hover:bg-layer-1"
          >
            <ChevronRight className="size-4" />
          </button>
        </div>
        <span className="text-body-sm-medium">{weekLabel(week)}</span>
        {total > 0 && <span className="text-body-sm-regular text-secondary">· {formatHours(total)}h</span>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {data && data.rows.length > 0 && (
            <CopyButton
              text={summaryAsText(data, (row, day) => forOsi(noteOf(row, day)))}
              label="Copy the whole week"
            />
          )}
          {data && data.rows.length > 0 && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => void write()}
              loading={writing}
              disabled={writing || !data.ready || !data.ai_available}
              prependIcon={<Sparkles className="size-3.5" />}
            >
              {written && !data.stale ? "Rewrite notes" : "Write notes with AI"}
            </Button>
          )}
        </div>
      </div>

      {data && data.rows.length > 0 && (
        <p className="text-caption-sm-regular text-tertiary">
          {!data.ready
            ? "Fill in your hours through Friday, then have AI write the notes. Until then the notes just list the work items."
            : !data.ai_available
              ? "AI isn't set up on this server yet, so the notes list the work items. You can still edit and copy them."
              : data.stale
                ? "Your hours or work changed since the notes were written. Write them again to catch up."
                : written
                  ? "Written by AI from your hours, notes, comments and changes on each work item. Edit anything before copying."
                  : "These notes just list the work items. Have AI write proper ones from what you did each day."}{" "}
          Copy each note into OSI One&apos;s Public notes for that day. Characters OSI One drops ( \ / # ~ &apos; &quot;
          ) are taken out.
        </p>
      )}

      {isLoading && !data && <p className="text-body-sm-regular text-tertiary">Loading…</p>}
      {data && data.rows.length === 0 && (
        <p className="rounded-md border border-subtle px-4 py-6 text-center text-body-sm-regular text-tertiary">
          No hours logged this week. Log them on My week first.
        </p>
      )}

      {data?.rows.map((row) => (
        <section key={row.key} className="overflow-hidden rounded-md border border-subtle">
          <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-subtle bg-layer-1 px-3 py-2">
            <span className="text-caption-sm-regular text-tertiary">Project</span>
            <span className="text-body-sm-medium">{row.osi_project}</span>
            <span className="text-caption-sm-regular text-tertiary">Task</span>
            <span className="text-body-sm-medium">{row.osi_task}</span>
            <span className="ml-auto text-body-sm-medium">{formatHours(row.minutes)}h</span>
          </header>
          <ul>
            {data.days
              .filter((day) => row.days[day]?.minutes)
              .map((day) => {
                const entry = row.days[day];
                const key = `${row.key}|${day}`;
                const note = noteOf(row.key, day);
                return (
                  <li key={day} className="flex flex-col gap-1.5 border-b border-subtle px-3 py-2.5 last:border-b-0">
                    <div className="flex items-center gap-2">
                      <span className="w-24 text-body-xs-medium">{dayLabel(day)}</span>
                      <span className="rounded-sm bg-layer-2 px-1.5 py-0.5 text-caption-sm-medium">
                        {formatHours(entry.minutes)}h
                      </span>
                      <span className="min-w-0 flex-1 truncate text-caption-sm-regular text-tertiary">
                        {entry.items.map((item) => `${item.identifier} ${formatHours(item.minutes)}h`).join(" · ")}
                      </span>
                      <CopyButton text={forOsi(note)} label={`Copy the note for ${dayLabel(day)}`} />
                    </div>
                    <textarea
                      aria-label={`Note for ${dayLabel(day)}`}
                      value={note}
                      rows={2}
                      onChange={(event) => setEdits((current) => ({ ...current, [key]: event.target.value }))}
                      className="w-full resize-y rounded-md border border-subtle bg-transparent px-2 py-1.5 text-[16px] outline-none focus:border-accent-strong md:text-body-xs-regular"
                    />
                  </li>
                );
              })}
          </ul>
        </section>
      ))}
    </div>
  );
});
