/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable } from "mobx";
import { localDay } from "./actual-end-date";

/** Returned when the person closes the dialog: the work item is not moved to done. */
export const COMPLETION_CANCELLED = Symbol("completion-cancelled");

export type TCompletionRequest = {
  issueName: string;
  stateName: string;
  startDate: string | null;
  dueDate: string | null;
  /** what the date field starts with */
  defaultDate: string;
};

type TPending = TCompletionRequest & { resolve: (value: string | typeof COMPLETION_CANCELLED) => void };

/**
 * Asks for the actual end date when a work item is moved to a done state. The dialog that answers it
 * is mounted once for the app (CompletionDateModal); stores await `ask` before saving the move.
 */
class CompletionPromptStore {
  pending: TPending | null = null;

  constructor() {
    makeObservable(this, { pending: observable.ref, ask: action, settle: action });
  }

  ask = (request: Omit<TCompletionRequest, "defaultDate"> & { current: string | null }) =>
    new Promise<string | typeof COMPLETION_CANCELLED>((resolve) => {
      // a newer request replaces one still open
      this.pending?.resolve(COMPLETION_CANCELLED);
      const { current, ...rest } = request;
      this.pending = { ...rest, defaultDate: current ?? localDay(new Date()), resolve };
    });

  settle = (value: string | typeof COMPLETION_CANCELLED) => {
    const pending = this.pending;
    this.pending = null;
    pending?.resolve(value);
  };
}

export const completionPrompt = new CompletionPromptStore();

/** True when a state change takes a work item into done from somewhere else. */
export const isCompleting = (fromGroup: string | undefined, toGroup: string | undefined): boolean =>
  toGroup === "completed" && fromGroup !== "completed";
