/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { DueDatePropertyIcon } from "@plane/propel/icons";
// types
import type { TIssue } from "@plane/types";
import { cn, getDate, renderFormattedPayloadDate } from "@plane/utils";
// components
import { DateDropdown } from "@/components/dropdowns/date";

type Props = {
  issue: TIssue;
  onClose: () => void;
  onChange: (
    issue: TIssue,
    data: Partial<TIssue>,
    updates: { changed_property: string; change_details: unknown }
  ) => void;
  disabled: boolean;
};

/** The day the work actually finished; filled in when the item is completed, editable afterwards. */
export const SpreadsheetActualEndDateColumn = observer(function SpreadsheetActualEndDateColumn(props: Props) {
  const { issue, onChange, disabled, onClose } = props;
  const late = !!issue.actual_end_date && !!issue.target_date && issue.actual_end_date > issue.target_date;

  return (
    <div className="h-11 border-b-[0.5px] border-subtle">
      <DateDropdown
        value={issue.actual_end_date ?? null}
        minDate={getDate(issue.start_date)}
        onChange={(data) => {
          const day = data ? renderFormattedPayloadDate(data) : null;
          onChange(issue, { actual_end_date: day }, { changed_property: "actual_end_date", change_details: day });
        }}
        disabled={disabled}
        placeholder="Actual end"
        icon={<DueDatePropertyIcon className="h-3 w-3 flex-shrink-0" />}
        buttonVariant="transparent-with-text"
        buttonContainerClassName="w-full"
        buttonClassName={cn(
          "rounded-none px-page-x text-left group-[.selected-issue-row]:bg-accent-primary/5 group-[.selected-issue-row]:hover:bg-accent-primary/10",
          { "text-danger-primary": late }
        )}
        optionsClassName="z-[9]"
        clearIconClassName="!text-primary"
        onClose={onClose}
      />
    </div>
  );
});
