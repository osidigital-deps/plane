/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import { CalendarCheck } from "lucide-react";
// plane imports
import { Button } from "@plane/propel/button";
import { EModalPosition, EModalWidth, ModalCore } from "@plane/ui";
import { renderFormattedDate } from "@plane/utils";
// store
import { localDay } from "@/store/issue/actual-end-date";
import { COMPLETION_CANCELLED, completionPrompt } from "@/store/issue/completion-prompt.store";

/** Asks for the actual end date whenever a work item is moved to a done state. Mounted once for the app. */
export const CompletionDateModal = observer(function CompletionDateModal() {
  const request = completionPrompt.pending;
  const [day, setDay] = useState("");

  useEffect(() => {
    if (request) setDay(request.defaultDate);
  }, [request]);

  if (!request) return null;

  const today = localDay(new Date());
  const minDay = request.startDate ?? undefined;
  const valid = !!day && day <= today && (!minDay || day >= minDay);
  const late = !!day && !!request.dueDate && day > request.dueDate;

  const confirm = () => {
    if (valid) completionPrompt.settle(day);
  };

  return (
    <ModalCore
      isOpen
      handleClose={() => completionPrompt.settle(COMPLETION_CANCELLED)}
      position={EModalPosition.CENTER}
      width={EModalWidth.MD}
    >
      <form
        className="flex flex-col gap-4 px-5 py-4"
        onSubmit={(event) => {
          event.preventDefault();
          confirm();
        }}
      >
        <div className="flex items-center gap-2">
          <CalendarCheck className="size-4 text-secondary" />
          <h3 className="text-16 font-medium">When did this finish?</h3>
        </div>
        <p className="text-13 text-secondary">
          Moving <span className="font-medium text-primary">{request.issueName}</span> to{" "}
          <span className="font-medium text-primary">{request.stateName}</span>. Record the day the work actually ended.
        </p>
        <div className="flex flex-col gap-1">
          <label htmlFor="actual-end-date" className="text-11 font-medium text-tertiary">
            Actual end date
          </label>
          <input
            id="actual-end-date"
            type="date"
            required
            value={day}
            min={minDay}
            max={today}
            onChange={(event) => setDay(event.target.value)}
            className="rounded-md border-[0.5px] border-subtle bg-surface-1 px-2 py-1.5 text-13 text-primary outline-none focus:border-accent-strong"
          />
          {(request.startDate || request.dueDate) && (
            <p className="text-11 text-tertiary">
              {[
                request.startDate && `Started ${renderFormattedDate(request.startDate)}`,
                request.dueDate && `Due ${renderFormattedDate(request.dueDate)}`,
              ]
                .filter(Boolean)
                .join(" · ")}
              {late && <span className="text-danger-primary"> · finished after the due date</span>}
            </p>
          )}
          {day > today && <p className="text-11 text-danger-primary">The end date can't be in the future.</p>}
          {!!minDay && !!day && day < minDay && (
            <p className="text-11 text-danger-primary">The end date can't be before the start date.</p>
          )}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="lg" onClick={() => completionPrompt.settle(COMPLETION_CANCELLED)}>
            Cancel
          </Button>
          <Button variant="primary" size="lg" type="submit" disabled={!valid}>
            Mark as {request.stateName}
          </Button>
        </div>
      </form>
    </ModalCore>
  );
});
