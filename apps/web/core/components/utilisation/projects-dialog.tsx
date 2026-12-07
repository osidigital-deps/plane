/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { Trash2, X } from "lucide-react";
import { Button } from "@plane/propel/button";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import { EModalPosition, EModalWidth, ModalCore } from "@plane/ui";
// services
import type { TUKind, TUProject } from "@/services/utilisation.service";
import { utilisationService } from "@/services/utilisation.service";

type Props = {
  workspaceSlug: string;
  isOpen: boolean;
  projects: TUProject[];
  onClose: () => void;
  onChange: () => unknown;
};

const KINDS: { value: TUKind; label: string }[] = [
  { value: "delivery", label: "Delivery" },
  { value: "presales", label: "Presales" },
  { value: "internal", label: "Internal" },
];
const errorMessage = (error: unknown) => (error as { error?: string } | undefined)?.error;

/** The projects hours go to. Delivery counts as billable unless switched off; presales and internal don't. */
export function ProjectsDialog({ workspaceSlug, isOpen, projects, onClose, onChange }: Props) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<TUKind>("delivery");
  const [busy, setBusy] = useState(false);
  // bumped when a save fails, so inputs drop what was typed and show the stored value again
  const [revision, setRevision] = useState(0);

  const run = async (action: () => Promise<unknown>, failure: string): Promise<boolean> => {
    let ok = true;
    try {
      await action();
    } catch (error) {
      ok = false;
      setToast({ type: TOAST_TYPE.ERROR, title: failure, message: errorMessage(error) });
      setRevision((r) => r + 1);
    }
    await onChange();
    return ok;
  };

  const add = async () => {
    if (!name.trim()) return;
    setBusy(true);
    const ok = await run(
      () => utilisationService.createProject(workspaceSlug, { name: name.trim(), kind }),
      "Could not add"
    );
    setBusy(false);
    if (ok) setName("");
  };

  const update = (project: TUProject, patch: Partial<TUProject>) =>
    void run(() => utilisationService.updateProject(workspaceSlug, project.id, patch), "Could not save");

  const remove = (project: TUProject) => {
    const hours = project.entry_count
      ? ` and the ${project.entry_count} ${project.entry_count === 1 ? "entry" : "entries"} of hours on it`
      : "";
    if (!window.confirm(`Delete ${project.name}${hours}?`)) return;
    void run(() => utilisationService.deleteProject(workspaceSlug, project.id), "Could not delete");
  };

  return (
    <ModalCore isOpen={isOpen} handleClose={onClose} position={EModalPosition.CENTER} width={EModalWidth.XXL}>
      <div className="flex flex-col gap-4 p-5">
        <div className="flex items-center justify-between">
          <h3 className="text-h5-medium">Projects</h3>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded-sm p-1 hover:bg-layer-1">
            <X className="size-4" />
          </button>
        </div>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Project or client name"
            aria-label="New project name"
            className="min-w-48 flex-1 rounded-md border border-subtle bg-transparent px-2 py-1.5 text-body-sm-regular"
          />
          <select
            value={kind}
            onChange={(event) => setKind(event.target.value as TUKind)}
            aria-label="New project type"
            className="rounded-md border border-subtle bg-surface-1 px-2 py-1.5 text-body-sm-regular"
          >
            {KINDS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
          <Button type="submit" variant="primary" size="sm" loading={busy} disabled={!name.trim()}>
            Add
          </Button>
        </form>
        <div className="max-h-96 overflow-y-auto">
          {projects.length === 0 ? (
            <p className="py-4 text-body-sm-regular text-tertiary">No projects yet.</p>
          ) : (
            <table className="w-full text-body-sm-regular">
              <thead className="text-caption-md-medium text-tertiary">
                <tr>
                  <th className="py-1 text-left font-medium">Name</th>
                  <th className="py-1 text-left font-medium">Type</th>
                  <th className="py-1 text-center font-medium">Billable</th>
                  <th className="py-1 text-right font-medium">Entries</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {projects.map((project) => (
                  <tr key={project.id} className="border-t border-subtle">
                    <td className="py-1 pr-2">
                      <input
                        key={`${project.id}-${project.name}-${revision}`}
                        defaultValue={project.name}
                        aria-label="Project name"
                        onBlur={(event) => {
                          const value = event.target.value.trim();
                          if (value && value !== project.name) update(project, { name: value });
                        }}
                        className="w-full rounded-sm border border-transparent bg-transparent px-1 py-0.5 hover:border-subtle focus:border-accent-strong"
                      />
                    </td>
                    <td className="py-1 pr-2">
                      <select
                        value={project.kind}
                        aria-label="Project type"
                        onChange={(event) => update(project, { kind: event.target.value as TUKind })}
                        className="rounded-sm border border-subtle bg-surface-1 px-1 py-0.5"
                      >
                        {KINDS.map((k) => (
                          <option key={k.value} value={k.value}>
                            {k.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-1 text-center">
                      <input
                        type="checkbox"
                        checked={project.billable}
                        aria-label="Billable"
                        onChange={(event) => update(project, { billable: event.target.checked })}
                      />
                    </td>
                    <td className="py-1 text-right text-secondary tabular-nums">{project.entry_count}</td>
                    <td className="py-1 text-right">
                      <button
                        type="button"
                        aria-label={`Delete ${project.name}`}
                        onClick={() => remove(project)}
                        className="rounded-sm p-1 text-tertiary hover:text-danger-primary"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <p className="text-caption-md-regular text-tertiary">
          Changing a project's type doesn't change whether it's billable; use the switch.
        </p>
      </div>
    </ModalCore>
  );
}
