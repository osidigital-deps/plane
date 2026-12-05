# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Public API (API key) for the fork's timesheets.

The behaviour lives in plane.app.views.timesheet, where the web app reaches it with session auth. These classes
reuse those views unchanged and only swap how the caller is identified (API key instead of session) and which
throttle applies, so the web app and API-key clients such as the Plane MCP server see exactly the same rules:
who may log, submit, review and report, and what each response contains.
"""

from plane.api.middleware.api_authentication import APIKeyAuthentication
from plane.api.rate_limit import ApiKeyRateThrottle
from plane.app.views.timesheet import (
    IssueWorkLogEndpoint,
    TimesheetActivityEndpoint,
    TimesheetProjectSettingEndpoint,
    TimesheetReportEndpoint,
    TimesheetReviewEndpoint,
    TimesheetSubmitEndpoint,
    TimesheetSummaryEndpoint,
    TimesheetWeekEndpoint,
)


class ApiKeyAccess:
    """Identify the caller by API key and apply the public API's rate limit."""

    authentication_classes = [APIKeyAuthentication]

    def get_throttles(self):
        return [ApiKeyRateThrottle()]


class TimesheetWeekAPIEndpoint(ApiKeyAccess, TimesheetWeekEndpoint):
    pass


class TimesheetSubmitAPIEndpoint(ApiKeyAccess, TimesheetSubmitEndpoint):
    pass


class TimesheetReviewAPIEndpoint(ApiKeyAccess, TimesheetReviewEndpoint):
    pass


class TimesheetReportAPIEndpoint(ApiKeyAccess, TimesheetReportEndpoint):
    pass


class TimesheetSummaryAPIEndpoint(ApiKeyAccess, TimesheetSummaryEndpoint):
    pass


class TimesheetActivityAPIEndpoint(ApiKeyAccess, TimesheetActivityEndpoint):
    pass


class TimesheetProjectSettingAPIEndpoint(ApiKeyAccess, TimesheetProjectSettingEndpoint):
    pass


class WorkItemWorkLogAPIEndpoint(ApiKeyAccess, IssueWorkLogEndpoint):
    pass
