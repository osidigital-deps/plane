/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react";
import { usePathname } from "next/navigation";
import { ArrowRight, FolderInput } from "lucide-react";
// plane imports
import { Button } from "@plane/propel/button";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import type { TIssue } from "@plane/types";
import { EIssuesStoreType } from "@plane/types";
import { CustomSearchSelect, CustomSelect, EModalPosition, EModalWidth, ModalCore } from "@plane/ui";
// hooks
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useIssues } from "@/hooks/store/use-issues";
import { useAppRouter } from "@/hooks/use-app-router";
// services
import type { TMovePreview, TMoveTargetWorkspace } from "@/services/issue/issue-move.service";
import { issueMoveService } from "@/services/issue/issue-move.service";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  issue: TIssue;
  workspaceSlug: string;
  /** the list the work item is shown in, so it can be taken out of it after the move */
  storeType?: EIssuesStoreType;
};

const errorMessage = (error: unknown, fallback: string) => (error as { error?: string } | undefined)?.error ?? fallback;

/** Moves a work item and its sub-items to another project, in this workspace or another one. */
export const MoveWorkItemModal = observer(function MoveWorkItemModal(props: Props) {
  const { isOpen, onClose, issue, workspaceSlug, storeType = EIssuesStoreType.PROJECT } = props;
  const router = useAppRouter();
  const pathname = usePathname();
  // the work item may be on screen in any of these lists; take it out of all of them after the move
  const lists = [
    useIssues(storeType).issues,
    useIssues(EIssuesStoreType.PROJECT).issues,
    useIssues(EIssuesStoreType.CYCLE).issues,
    useIssues(EIssuesStoreType.MODULE).issues,
    useIssues(EIssuesStoreType.PROJECT_VIEW).issues,
    useIssues(EIssuesStoreType.GLOBAL).issues,
  ] as unknown as { removeIssueFromList?: (id: string) => void }[];
  const { peekIssue, setPeekIssue } = useIssueDetail();
  // state
  const [workspaces, setWorkspaces] = useState<TMoveTargetWorkspace[] | null>(null);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [preview, setPreview] = useState<TMovePreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isMoving, setIsMoving] = useState(false);

  const sourceProjectId = issue.project_id ?? "";

  // load the places this work item can go
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setWorkspaces(null);
    setProjectId(null);
    setPreview(null);
    const load = async () => {
      try {
        const list = await issueMoveService.getTargets(workspaceSlug, sourceProjectId, issue.id);
        if (cancelled) return;
        setWorkspaces(list);
        setWorkspaceId(list[0]?.id ?? null);
      } catch (error) {
        if (cancelled) return;
        setWorkspaces([]);
        setPreviewError(errorMessage(error, "Could not load projects."));
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [isOpen, workspaceSlug, sourceProjectId, issue.id]);

  // preview the move whenever a project is picked
  useEffect(() => {
    if (!isOpen || !projectId) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    setIsLoadingPreview(true);
    setPreviewError(null);
    const load = async () => {
      try {
        const result = await issueMoveService.preview(workspaceSlug, sourceProjectId, issue.id, projectId);
        if (!cancelled) setPreview(result);
      } catch (error) {
        if (!cancelled) {
          setPreview(null);
          setPreviewError(errorMessage(error, "Could not preview this move."));
        }
      } finally {
        if (!cancelled) setIsLoadingPreview(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [isOpen, projectId, workspaceSlug, sourceProjectId, issue.id]);

  const workspace = useMemo(() => workspaces?.find((w) => w.id === workspaceId), [workspaces, workspaceId]);

  const handleClose = () => {
    setIsMoving(false);
    setPreviewError(null);
    onClose();
  };

  const handleMove = async () => {
    if (!projectId) return;
    setIsMoving(true);
    try {
      const result = await issueMoveService.move(workspaceSlug, sourceProjectId, issue.id, projectId);
      // take the moved work items out of the list they were shown in
      for (const id of result.moved_ids) for (const list of lists) list.removeIssueFromList?.(id);
      if (peekIssue && result.moved_ids.includes(peekIssue.issueId)) setPeekIssue(undefined);

      const href = `/${result.workspace_slug}/browse/${result.identifier}/`;
      const onDetailPage = pathname?.includes("/browse/") || pathname?.includes(`/issues/${issue.id}`);
      handleClose();
      if (onDetailPage) router.push(href);
      setToast({
        type: TOAST_TYPE.SUCCESS,
        title: `Moved to ${result.identifier}`,
        message:
          result.moved > 1
            ? `${result.old_identifier} and ${result.moved - 1} sub-item${result.moved > 2 ? "s" : ""} moved. The old ID still opens it.`
            : `${result.old_identifier} moved. The old ID still opens it.`,
        actionItems: onDetailPage ? undefined : (
          <button type="button" className="text-11 font-medium text-accent-primary" onClick={() => router.push(href)}>
            Open {result.identifier}
          </button>
        ),
      });
    } catch (error) {
      setIsMoving(false);
      setToast({
        type: TOAST_TYPE.ERROR,
        title: "Move failed",
        message: errorMessage(error, "The work item could not be moved. Nothing was changed."),
      });
    }
  };

  const projectOptions = (workspace?.projects ?? []).map((project) => ({
    value: project.id,
    query: `${project.name} ${project.identifier}`,
    content: (
      <span className="flex items-center gap-2">
        <span className="text-tertiary">{project.identifier}</span>
        <span className="truncate">{project.name}</span>
      </span>
    ),
  }));
  const selectedProject = workspace?.projects.find((p) => p.id === projectId);

  return (
    <ModalCore isOpen={isOpen} handleClose={handleClose} position={EModalPosition.CENTER} width={EModalWidth.XL}>
      <div className="flex flex-col gap-4 px-5 py-4">
        <div className="flex items-center gap-2">
          <FolderInput className="size-4 text-secondary" />
          <h3 className="text-16 font-medium">Move work item</h3>
        </div>
        <p className="text-13 text-secondary">
          Moves <span className="font-medium text-primary">{issue.name}</span> and its sub-items. Comments, attachments,
          links and history come along; it gets a new ID in the target project, and the old ID keeps working.
        </p>

        {workspaces === null ? (
          <p className="text-13 text-tertiary">Loading projects…</p>
        ) : workspaces.length === 0 ? (
          <p className="text-13 text-tertiary">
            There is no other project where you are an admin or member, so there is nowhere to move it.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <span className="text-11 font-medium text-tertiary">Workspace</span>
              <CustomSelect
                value={workspaceId}
                onChange={(value: string) => {
                  setWorkspaceId(value);
                  setProjectId(null);
                }}
                label={<span className="truncate">{workspace?.name ?? "Pick a workspace"}</span>}
                buttonClassName="w-full rounded-md border-[0.5px] border-subtle px-2 py-1.5 text-13"
                className="w-full"
                maxHeight="md"
              >
                {workspaces.map((ws) => (
                  <CustomSelect.Option key={ws.id} value={ws.id}>
                    {ws.name}
                    {ws.is_current ? " (this workspace)" : ""}
                  </CustomSelect.Option>
                ))}
              </CustomSelect>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-11 font-medium text-tertiary">Project</span>
              <CustomSearchSelect
                value={projectId}
                onChange={(value: string) => setProjectId(value)}
                options={projectOptions}
                label={
                  <span className={selectedProject ? "truncate" : "truncate text-placeholder"}>
                    {selectedProject ? `${selectedProject.identifier} · ${selectedProject.name}` : "Pick a project"}
                  </span>
                }
                className="w-full"
                buttonClassName="w-full rounded-md border-[0.5px] border-subtle px-2 py-1.5 text-13"
                maxHeight="md"
              />
            </div>
          </div>
        )}

        {isLoadingPreview && <p className="text-13 text-tertiary">Checking what carries over…</p>}
        {previewError && <p className="text-13 text-danger-primary">{previewError}</p>}

        {preview && !isLoadingPreview && (
          <div className="flex flex-col gap-2 rounded-md border-[0.5px] border-subtle bg-layer-1 p-3 text-13">
            <div className="flex items-center gap-2 font-medium">
              <span>{preview.work_item}</span>
              <ArrowRight className="size-3.5 text-tertiary" />
              <span>{preview.new_identifier}</span>
              {preview.target.cross_workspace && (
                <span className="rounded-sm bg-layer-2 px-1.5 py-0.5 text-11 text-secondary">other workspace</span>
              )}
            </div>
            {preview.sub_items > 0 && (
              <p className="text-secondary">
                {preview.sub_items} sub-item{preview.sub_items === 1 ? "" : "s"} move along.
              </p>
            )}
            {preview.state.from && (
              <p className="text-secondary">
                State: {preview.state.from}
                {preview.state.to && preview.state.to !== preview.state.from ? ` → ${preview.state.to}` : " (same)"}
              </p>
            )}
            {preview.labels_created.length > 0 && (
              <p className="text-secondary">New labels in the target: {preview.labels_created.join(", ")}</p>
            )}
            {preview.people_dropped.length > 0 && (
              <p className="text-secondary">
                Not members there, so removed as assignee, lead or reviewer: {preview.people_dropped.join(", ")}
              </p>
            )}
            {preview.dropped.length > 0 && <p className="text-secondary">Left behind: {preview.dropped.join(", ")}</p>}
            {preview.labels_created.length === 0 &&
              preview.people_dropped.length === 0 &&
              preview.dropped.length === 0 && <p className="text-secondary">Everything carries over.</p>}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="lg" onClick={handleClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="lg"
            onClick={() => void handleMove()}
            loading={isMoving}
            disabled={!preview || isLoadingPreview || isMoving}
          >
            {isMoving ? "Moving…" : preview ? `Move to ${preview.target.project_identifier}` : "Move"}
          </Button>
        </div>
      </div>
    </ModalCore>
  );
});
