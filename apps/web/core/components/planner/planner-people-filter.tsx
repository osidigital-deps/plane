/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { Avatar } from "@plane/ui";
import { getFileURL } from "@plane/utils";
// hooks
import { useMember } from "@/hooks/store/use-member";

type Props = {
  /** everyone who can be picked, busiest first */
  personIds: string[];
  selected: ReadonlySet<string>;
  onChange: (selected: Set<string>) => void;
  /** avatars shown before the rest fold into "+N" */
  max?: number;
  size?: number;
};

/**
 * Jira-style quick filter: people's avatars side by side. Clicking one picks it (several can be picked);
 * the planner then shows the work items any picked person leads or is assigned to.
 */
export const PlannerPeopleFilter = observer(function PlannerPeopleFilter(props: Props) {
  const { personIds, selected, onChange, max = 10, size = 26 } = props;
  const { getUserDetails } = useMember();
  if (personIds.length === 0) return null;

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };
  const name = (id: string) => getUserDetails(id)?.display_name ?? "Former member";
  // picked people stay in view even when they would fold into "+N"
  const shown = personIds.slice(0, max);
  const folded = personIds.slice(max);
  for (const id of folded) if (selected.has(id)) shown.push(id);
  const rest = folded.filter((id) => !selected.has(id));

  return (
    <div className="flex items-center gap-1.5" role="group" aria-label="Filter by person">
      <div className="flex items-center -space-x-1.5">
        {shown.map((id) => {
          const member = getUserDetails(id);
          const on = selected.has(id);
          return (
            <button
              key={id}
              type="button"
              aria-pressed={on}
              aria-label={name(id)}
              title={`${name(id)}: work items they lead or are assigned to`}
              onClick={() => toggle(id)}
              className={`relative rounded-full transition-transform hover:z-10 hover:-translate-y-0.5 focus-visible:z-10 ${
                on ? "ring-offset-surface-1 z-[5] ring-2 ring-accent-strong ring-offset-1" : "ring-surface-1 ring-2"
              }`}
            >
              <Avatar
                name={member?.display_name}
                src={getFileURL(member?.avatar_url ?? "")}
                size={size}
                showTooltip={false}
              />
            </button>
          );
        })}
      </div>
      {rest.length > 0 && (
        <details className="relative">
          <summary
            className="flex cursor-pointer list-none items-center justify-center rounded-full bg-layer-2 text-caption-sm-medium text-secondary hover:bg-layer-1-hover"
            style={{ width: size, height: size }}
            title="More people"
          >
            +{rest.length}
          </summary>
          <div className="absolute top-full right-0 z-30 mt-1 max-h-72 w-56 overflow-y-auto rounded-md border border-subtle bg-surface-1 p-1 shadow-raised-200">
            {rest.map((id) => {
              const member = getUserDetails(id);
              return (
                <label
                  key={id}
                  className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-caption-md-regular hover:bg-layer-1"
                >
                  <input type="checkbox" checked={selected.has(id)} onChange={() => toggle(id)} />
                  <Avatar name={member?.display_name} src={getFileURL(member?.avatar_url ?? "")} size="sm" />
                  <span className="truncate">{name(id)}</span>
                </label>
              );
            })}
          </div>
        </details>
      )}
      {selected.size > 0 && (
        <button
          type="button"
          onClick={() => onChange(new Set())}
          className="text-caption-sm-medium text-accent-primary hover:underline"
        >
          Clear
        </button>
      )}
    </div>
  );
});
