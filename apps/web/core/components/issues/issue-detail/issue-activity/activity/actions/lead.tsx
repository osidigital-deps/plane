/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { CalendarCheck, CirclePause, Crown, FolderInput, UserCheck } from "lucide-react";
import { renderFormattedDate } from "@plane/utils";
// hooks
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
// components
import { IssueActivityBlockComponent } from "./";

type TProps = { activityId: string; ends: "top" | "bottom" | undefined };

export const IssueLeadActivity = observer(function IssueLeadActivity(props: TProps) {
  const { activityId, ends } = props;
  const {
    activity: { getActivityById },
  } = useIssueDetail();
  const activity = getActivityById(activityId);
  if (!activity) return <></>;
  return (
    <IssueActivityBlockComponent
      icon={<Crown className="h-3.5 w-3.5 text-secondary" aria-hidden="true" />}
      activityId={activityId}
      ends={ends}
    >
      <>
        {activity.new_value ? (
          <>
            set the lead to <span className="font-medium text-primary">{activity.new_value}</span>.
          </>
        ) : (
          <>removed the lead.</>
        )}
      </>
    </IssueActivityBlockComponent>
  );
});

export const IssueReviewerActivity = observer(function IssueReviewerActivity(props: TProps) {
  const { activityId, ends } = props;
  const {
    activity: { getActivityById },
  } = useIssueDetail();
  const activity = getActivityById(activityId);
  if (!activity) return <></>;
  return (
    <IssueActivityBlockComponent
      icon={<UserCheck className="h-3.5 w-3.5 text-secondary" aria-hidden="true" />}
      activityId={activityId}
      ends={ends}
    >
      <>
        {activity.new_value ? (
          <>
            set the reviewer to <span className="font-medium text-primary">{activity.new_value}</span>.
          </>
        ) : (
          <>removed the reviewer.</>
        )}
      </>
    </IssueActivityBlockComponent>
  );
});

export const IssueHeldForActivity = observer(function IssueHeldForActivity(props: TProps) {
  const { activityId, ends } = props;
  const {
    activity: { getActivityById },
  } = useIssueDetail();
  const activity = getActivityById(activityId);
  if (!activity) return <></>;
  return (
    <IssueActivityBlockComponent
      icon={<CirclePause className="h-3.5 w-3.5 text-secondary" aria-hidden="true" />}
      activityId={activityId}
      ends={ends}
    >
      <>
        {activity.new_value ? (
          <>
            put this on hold for <span className="font-medium text-primary">{activity.new_value}</span>.
          </>
        ) : (
          <>cleared the work item this was on hold for.</>
        )}
      </>
    </IssueActivityBlockComponent>
  );
});

export const IssueMovedActivity = observer(function IssueMovedActivity(props: TProps) {
  const { activityId, ends } = props;
  const {
    activity: { getActivityById },
  } = useIssueDetail();
  const activity = getActivityById(activityId);
  if (!activity) return <></>;
  return (
    <IssueActivityBlockComponent
      icon={<FolderInput className="h-3.5 w-3.5 text-secondary" aria-hidden="true" />}
      activityId={activityId}
      ends={ends}
    >
      <>
        moved this work item from <span className="font-medium text-primary">{activity.old_value}</span> to{" "}
        <span className="font-medium text-primary">{activity.new_value}</span>.
      </>
    </IssueActivityBlockComponent>
  );
});

export const IssueActualEndDateActivity = observer(function IssueActualEndDateActivity(props: TProps) {
  const { activityId, ends } = props;
  const {
    activity: { getActivityById },
  } = useIssueDetail();
  const activity = getActivityById(activityId);
  if (!activity) return <></>;
  return (
    <IssueActivityBlockComponent
      icon={<CalendarCheck className="h-3.5 w-3.5 text-secondary" aria-hidden="true" />}
      activityId={activityId}
      ends={ends}
    >
      <>
        {activity.new_value ? (
          <>
            set the actual end date to{" "}
            <span className="font-medium text-primary">{renderFormattedDate(activity.new_value)}</span>.
          </>
        ) : (
          <>cleared the actual end date.</>
        )}
      </>
    </IssueActivityBlockComponent>
  );
});
