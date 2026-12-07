/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Fragment, useState } from "react";
import { observer } from "mobx-react";
import { ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import { Avatar, CustomSearchSelect } from "@plane/ui";
import { getFileURL } from "@plane/utils";
// hooks
import { useMember } from "@/hooks/store/use-member";
import { useNarrowScreen } from "@/hooks/use-narrow-screen";
// services
import type { TUPerson, TUProject, TUtilisationYear } from "@/services/utilisation.service";
import { utilisationService } from "@/services/utilisation.service";
// local
import { PersonEditor } from "./person-editor";
import type { TPersonYear } from "./utilisation-utils";
import { fmtHours, fmtPct, personYear } from "./utilisation-utils";

type Props = {
  workspaceSlug: string;
  year: TUtilisationYear;
  months: string[];
  projectsById: Record<string, TUProject>;
  today: Date;
  onChange: () => unknown;
};

const errorMessage = (error: unknown) => (error as { error?: string } | undefined)?.error;

/** Projected billability against the person's target: green on or above it, amber below. */
function Projected({ stats, target }: { stats: TPersonYear; target: number }) {
  if (stats.projectedPct === null) return <span className="text-tertiary">–</span>;
  const onTarget = stats.projectedPct >= target / 100;
  return (
    <span className={onTarget ? "text-success-primary" : "text-warning-primary"}>
      {fmtPct(stats.projectedPct)} {onTarget ? "✓" : "⚠"}
    </span>
  );
}

function Need({ stats }: { stats: TPersonYear }) {
  if (stats.available === 0) return <span className="text-tertiary">–</span>;
  if (stats.needed === 0) return <span className="text-success-primary">On target</span>;
  return (
    <span>
      +{fmtHours(stats.needed)} h
      {stats.remainingMonths > 0 && <span className="text-tertiary"> ({fmtHours(stats.neededPerMonth)}/mo)</span>}
    </span>
  );
}

/** Everyone on the page with their year at a glance; a row opens their hours, project by project. */
export const PeopleTable = observer(function PeopleTable(props: Props) {
  const { workspaceSlug, year, months, projectsById, today, onChange } = props;
  const {
    getUserDetails,
    workspace: { workspaceMemberIds },
  } = useMember();
  const narrow = useNarrowScreen();
  const [open, setOpen] = useState<string | null>(null);
  // bumped when a save fails, so inputs drop what was typed and show the stored value again
  const [revision, setRevision] = useState(0);

  const name = (memberId: string) => getUserDetails(memberId)?.display_name ?? "Former member";
  const onPage = new Set(year.people.map((p) => p.member_id));
  const addable = (workspaceMemberIds ?? []).filter((id) => !onPage.has(id));
  const rows = year.people.map((person) => ({
    person,
    stats: personYear(person, months, year.entries, projectsById, year.settings, today),
  }));

  const run = async (action: () => Promise<unknown>, failure: string) => {
    try {
      await action();
      onChange();
    } catch (error) {
      setToast({ type: TOAST_TYPE.ERROR, title: failure, message: errorMessage(error) });
      setRevision((r) => r + 1);
      onChange();
    }
  };

  const addPerson = (memberId: string) =>
    run(
      () => utilisationService.createPerson(workspaceSlug, { member_id: memberId, start_date: months[0] }),
      "Could not add the person"
    );
  const updatePerson = (person: TUPerson, patch: Partial<TUPerson>) =>
    run(async () => {
      try {
        await utilisationService.updatePerson(workspaceSlug, person.id, patch);
      } catch (error) {
        // new dates that leave hours outside them: those hours would still count, so delete them on a yes
        const outside = (error as { outside_entries?: number } | undefined)?.outside_entries;
        if (!outside) throw error;
        const span = outside === 1 ? "1 month" : `${outside} months`;
        if (!window.confirm(`${span} of hours fall outside the new dates and will be deleted. Change the dates?`)) {
          setRevision((r) => r + 1);
          return;
        }
        await utilisationService.updatePerson(workspaceSlug, person.id, { ...patch, drop_outside: true });
      }
    }, "Could not save");
  const removePerson = (person: TUPerson) => {
    const count = year.entries.filter((e) => e.person_id === person.id).length;
    const message = `Take ${name(person.member_id)} off the page? Their hours in every year will be deleted${
      count ? ` (${count} entries this year)` : ""
    }.`;
    if (!window.confirm(message)) return;
    void run(() => utilisationService.deletePerson(workspaceSlug, person.id), "Could not remove the person");
  };

  const avatar = (memberId: string) => {
    const member = getUserDetails(memberId);
    return <Avatar name={member?.display_name} src={getFileURL(member?.avatar_url ?? "")} size="sm" />;
  };

  const addButton = (
    <CustomSearchSelect
      value={null}
      onChange={(memberId: string) => void addPerson(memberId)}
      options={addable.map((id) => ({
        value: id,
        query: name(id),
        content: (
          <span className="flex items-center gap-1.5">
            {avatar(id)}
            {name(id)}
          </span>
        ),
      }))}
      label={
        <span className="flex items-center gap-1 text-caption-md-medium text-accent-primary">
          <Plus className="size-3.5" /> Person
        </span>
      }
      buttonClassName="rounded-md border border-subtle px-2 py-1"
      maxHeight="md"
      noChevron
    />
  );

  const editor = (person: TUPerson) => (
    <PersonEditor
      workspaceSlug={workspaceSlug}
      person={person}
      year={year}
      months={months}
      projectsById={projectsById}
      today={today}
      onChange={onChange}
    />
  );

  const dateInput = (person: TUPerson, field: "start_date" | "end_date") => (
    <input
      key={`${person.id}-${field}-${person[field] ?? ""}-${revision}`}
      type="date"
      aria-label={field === "start_date" ? "Start date" : "End date"}
      defaultValue={person[field] ?? ""}
      onBlur={(event) => {
        // a half-typed date reads as "": leave the stored date alone
        if (event.target.validity.badInput) {
          setRevision((r) => r + 1);
          return;
        }
        const value = event.target.value || null;
        if (value !== person[field] && (value || field === "end_date"))
          void updatePerson(person, { [field]: value } as Partial<TUPerson>);
      }}
      className="w-32 rounded-sm border border-transparent bg-transparent px-1 py-0.5 hover:border-subtle focus:border-accent-strong"
    />
  );

  const targetInput = (person: TUPerson) => (
    <span className="inline-flex items-center gap-0.5">
      <input
        key={`${person.id}-target-${person.target_pct}-${revision}`}
        type="number"
        min={0}
        max={100}
        aria-label="Target billability %"
        defaultValue={person.target_pct}
        onBlur={(event) => {
          const value = Number(event.target.value);
          if (Number.isInteger(value) && value >= 0 && value <= 100 && value !== person.target_pct)
            void updatePerson(person, { target_pct: value });
        }}
        className="w-12 rounded-sm border border-transparent bg-transparent px-1 py-0.5 text-right hover:border-subtle focus:border-accent-strong"
      />
      %
    </span>
  );

  if (rows.length === 0)
    return (
      <div className="flex flex-col items-start gap-3 rounded-md border border-dashed border-subtle p-6 text-body-sm-regular text-secondary">
        <p>Add the people whose billability you track, then the projects their hours go to.</p>
        {addButton}
      </div>
    );

  if (narrow)
    return (
      <div className="flex flex-col gap-2">
        {rows.map(({ person, stats }) => (
          <div
            key={person.id}
            className={`rounded-md border border-subtle ${stats.available === 0 ? "opacity-60" : ""}`}
          >
            <button
              type="button"
              onClick={() => setOpen(open === person.id ? null : person.id)}
              className="flex w-full items-center gap-2 p-3 text-left"
            >
              {avatar(person.member_id)}
              <span className="flex-1 truncate text-body-sm-medium">{name(person.member_id)}</span>
              <span className="text-caption-md-medium">
                <Projected stats={stats} target={person.target_pct} />
              </span>
            </button>
            <div className="flex flex-wrap gap-x-4 gap-y-1 px-3 pb-3 text-caption-md-regular text-secondary">
              <span>Target {targetInput(person)}</span>
              <span>
                Need <Need stats={stats} />
              </span>
            </div>
            {open === person.id && (
              <div className="flex flex-col gap-2 border-t border-subtle p-3 text-caption-md-regular">
                <label className="flex items-center justify-between">Start {dateInput(person, "start_date")}</label>
                <label className="flex items-center justify-between">End {dateInput(person, "end_date")}</label>
                {editor(person)}
                <button type="button" onClick={() => removePerson(person)} className="self-start text-danger-primary">
                  Take off the page
                </button>
              </div>
            )}
          </div>
        ))}
        <div>{addButton}</div>
      </div>
    );

  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto rounded-md border border-subtle">
        <table className="w-full text-caption-md-regular">
          <thead className="bg-layer-1 text-tertiary">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Person</th>
              <th className="px-2 py-2 text-left font-medium">Start</th>
              <th className="px-2 py-2 text-left font-medium">End</th>
              <th className="px-2 py-2 text-right font-medium">Target</th>
              <th className="px-2 py-2 text-right font-medium" title="Working hours available this year">
                Available
              </th>
              <th className="px-2 py-2 text-right font-medium" title="Billable hours entered as actuals">
                Actual
              </th>
              <th className="px-2 py-2 text-right font-medium" title="Billable hours entered as forecasts">
                Forecast
              </th>
              <th className="px-2 py-2 text-right font-medium" title="Actual billable ÷ available, up to last month">
                To date
              </th>
              <th className="px-2 py-2 text-right font-medium" title="(Actual + forecast billable) ÷ available">
                Projected
              </th>
              <th className="px-2 py-2 text-right font-medium" title="Billable hours still needed to reach the target">
                Need
              </th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {rows.map(({ person, stats }) => (
              <Fragment key={person.id}>
                <tr
                  className={`group border-t border-subtle hover:bg-layer-1/50 ${stats.available === 0 ? "text-tertiary opacity-60" : ""}`}
                  title={stats.available === 0 ? "Not employed in this financial year" : undefined}
                >
                  <td className="px-3 py-1.5">
                    <button
                      type="button"
                      onClick={() => setOpen(open === person.id ? null : person.id)}
                      className="flex items-center gap-2 text-body-sm-medium"
                    >
                      {open === person.id ? (
                        <ChevronDown className="size-3.5 text-tertiary" />
                      ) : (
                        <ChevronRight className="size-3.5 text-tertiary" />
                      )}
                      {avatar(person.member_id)}
                      {name(person.member_id)}
                    </button>
                  </td>
                  <td className="px-2 py-1.5">{dateInput(person, "start_date")}</td>
                  <td className="px-2 py-1.5">{dateInput(person, "end_date")}</td>
                  <td className="px-2 py-1.5 text-right">{targetInput(person)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{fmtHours(stats.available)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{fmtHours(stats.actualBillable)}</td>
                  <td className="px-2 py-1.5 text-right text-secondary tabular-nums">
                    {fmtHours(stats.forecastBillable)}
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{fmtPct(stats.toDatePct)}</td>
                  <td className="px-2 py-1.5 text-right font-medium tabular-nums">
                    <Projected stats={stats} target={person.target_pct} />
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    <Need stats={stats} />
                  </td>
                  <td className="px-1">
                    <button
                      type="button"
                      aria-label={`Take ${name(person.member_id)} off the page`}
                      onClick={() => removePerson(person)}
                      className="rounded-sm p-1 text-tertiary opacity-0 group-hover:opacity-100 hover:text-danger-primary focus:opacity-100"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </td>
                </tr>
                {open === person.id && (
                  <tr className="border-t border-subtle bg-layer-1/30">
                    <td colSpan={11} className="p-3">
                      {editor(person)}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <div>{addButton}</div>
    </div>
  );
});
