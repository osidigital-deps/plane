# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Reuse a web-app view (plane.app.views) as a public API view.

Mixed in before an app view, it identifies the caller by API key instead of session and applies the public API's
rate limit. Everything else -- permissions, validation, responses -- stays the app view's own, so the web app and
API-key clients (such as the Plane MCP server) follow the same rules.
"""

from plane.api.middleware.api_authentication import APIKeyAuthentication
from plane.api.rate_limit import ApiKeyRateThrottle


class ApiKeyAccess:
    authentication_classes = [APIKeyAuthentication]

    def get_throttles(self):
        return [ApiKeyRateThrottle()]
