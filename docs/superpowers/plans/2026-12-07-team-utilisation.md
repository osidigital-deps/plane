# Team Utilisation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A workspace-admin-only "Team utilisation" page that tracks each person's billability across the financial year (April–March) against a personal target, from hours typed in per person × project × month, with a month heat map and a team split of Delivery / Presales / Internal hours.

**Architecture:** There are four new workspace-scoped Django models with admin-only endpoints. One GET returns a whole financial year, and small writes cover settings, people, projects and entries. Every number (available hours, %, hours needed) is calculated in the web app by pure, unit-tested functions. The page follows the existing fork pages (Team workload, Timesheets): its own sidebar item, route, header, a root component with SWR, and a mobile-friendly layout.

**Tech Stack:** Django/DRF and pytest (Docker test stack); React Router, MobX observer, SWR, Tailwind tokens and vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-team-utilisation-design.md`

## Global Constraints

- Admins only: every endpoint is `@allow_permission([ROLE.ADMIN], level="WORKSPACE")`; the sidebar item has `access: [EUserWorkspaceRoles.ADMIN]`.
- Defaults: `annual_hours = 2080`, `fy_start_month = 4` (April), `target_pct = 70`. A month's full hours are `annual_hours / 12`.
- Proration: in the month a person joins (or leaves), available hours = monthly hours × (weekdays they are employed that month ÷ weekdays in the month). Months outside employment have 0 available and show "–".
- Project kinds: `delivery | presales | internal`. A new project's `billable` defaults to `kind === "delivery"`, and the user can override it.
- Entries: `is_forecast` defaults to true for the current month and later, and false for earlier months. Hours are 0–744, with 2 decimals. Saving 0 hours deletes the entry.
- Formulas: `projectedPct = (actualBillable + forecastBillable) / available`; `toDatePct = actualBillable / available up to and including last month`; `needed = max(0, target × available − (actualBillable + forecastBillable))`; `neededPerMonth = needed / remaining months of employment from the current month (min 1)`.
- Heat map: one hue, light to dark as % rises. The palette is checked with the dataviz skill's `validate_palette.js` in light and dark mode. Forecast-only cells are hatched, cells below target get a marker, and text uses text tokens, never the ramp colour.
- Fork conventions: SPDX header on new files, `// fork:` comment on changed upstream lines, no i18n beyond the sidebar label key, `oxfmt`/`oxlint --deny-warnings` clean, ruff 0.9 clean.

## Review Focus

1. **A person whose dates fall entirely outside the selected year** (joins after March, or left before April): available is 0, so % must be "–", never NaN or Infinity, and they're listed but greyed out. → Task 2 test `outside the year`.
2. **Typing hours into a month the person wasn't employed:** the cell is disabled in the editor and the API rejects it with 400. → Task 1 test `test_entry_outside_employment_rejected`, Task 4 editor disables the cell.
3. **Deleting a project or person that has entries** must ask first ("12 entries will be deleted") and then cascade. → Task 1 test `test_delete_project_cascades`.
4. **A financial year starting in January** (fy_start_month = 1) or a year boundary: months and FY labels must not slip a year. → Task 2 test `january start`.
5. **Target 0% or 100%, and over-delivery:** needed never goes negative; above 100% shows as a number but the shade is capped at the darkest step. → Task 2 tests `over target` and `shade caps`.

---

### Task 1: Models, migration and admin-only API

**Files:**

- Create: `apps/api/plane/db/models/utilisation.py`
- Modify: `apps/api/plane/db/models/__init__.py` (export the 4 models)
- Create: `apps/api/plane/db/migrations/0133_utilisation.py` (via `makemigrations`)
- Create: `apps/api/plane/app/views/utilisation.py`
- Modify: `apps/api/plane/app/views/__init__.py`, `apps/api/plane/app/urls/workspace.py` (after the timesheets block, `# fork:` comment)
- Test: `apps/api/plane/tests/contract/app/test_utilisation_app.py`

**Interfaces:**

- Produces (models, all `WorkspaceBaseModel`, soft-delete-aware unique constraints like `TimesheetProjectSetting`):
  - `UtilisationSetting(annual_hours: PositiveInt=2080, fy_start_month: PositiveSmallInt=4 [1..12])`, unique on workspace.
  - `UtilisationPerson(member: FK User, start_date: Date, end_date: Date|null, target_pct: PositiveSmallInt=70 [0..100])`, unique on (workspace, member).
  - `UtilisationProject(name: Char(255), kind: Char choices delivery|presales|internal, billable: Bool)`, unique on (workspace, name).
  - `UtilisationEntry(person: FK cascade, project: FK cascade, month: Date [first of month], hours: Decimal(6,2) [0..744], is_forecast: Bool)`, unique on (person, project, month).
- Produces (HTTP, under `workspaces/<slug>/utilisation/`):
  - `GET ?fy=2026` → `{settings:{annual_hours, fy_start_month}, fy, people:[{id, member_id, start_date, end_date, target_pct}], projects:[{id, name, kind, billable, entry_count}], entries:[{person_id, project_id, month, hours, is_forecast}]}`. Entries are limited to the 12 months of that year. Without `fy`, it uses the year containing today.
  - `PATCH settings/` takes `{annual_hours?, fy_start_month?}`.
  - `POST people/` takes `{member_id, start_date, end_date?, target_pct?}`. The member must be an active workspace member. `PATCH|DELETE people/<uuid>/`.
  - `POST projects/` takes `{name, kind, billable?}`. `PATCH|DELETE projects/<uuid>/`.
  - `PUT entries/` takes `{person_id, project_id, month:"YYYY-MM-01", hours, is_forecast}` and upserts. `hours == 0` deletes. A month outside employment returns 400.

- [ ] **Step 1: Write the failing contract tests** in `test_utilisation_app.py` (fixtures follow `test_timesheets_app.py`; `session_client` is the admin):
  - `test_member_forbidden`: a role-15 member gets 403 on GET.
  - `test_year_roundtrip`: POST person (start `2026-10-13`, target 85), POST project `{name:"Acme", kind:"delivery"}` → `billable is True`. POST `{name:"Bid", kind:"presales"}` → `billable is False`. PUT entry Oct 2026 40h actual. Then `GET ?fy=2026` returns 1 person, 2 projects and 1 entry with `hours == "40.00"`. `GET ?fy=2025` returns 0 entries.
  - `test_entry_zero_deletes`: PUT 40, then PUT 0 → the entry is gone.
  - `test_entry_outside_employment_rejected`: PUT `2026-09-01` for the Oct-13 starter → 400.
  - `test_delete_project_cascades`: deleting the project removes its entries.
  - `test_settings_patch`: `{fy_start_month: 1, annual_hours: 1920}` is reflected in GET. `fy_start_month: 13` → 400.
- [ ] **Step 2: Run them and see them fail.**
      `docker compose -f docker-compose-test.yml -f <scratchpad>/minio-stub.yml run --rm api-tests pytest plane/tests/contract/app/test_utilisation_app.py -q` → errors (no module/URLs).
- [ ] **Step 3: Implement the models, `makemigrations db --name utilisation`, the views (`UtilisationEndpoint`, `UtilisationSettingsEndpoint`, `UtilisationPersonEndpoint`, `UtilisationProjectEndpoint`, `UtilisationEntryEndpoint`) and the URLs.** FY range is `date(fy, start, 1)` up to (excluding) the same date a year later. Employment check: an entry month is valid when `month <= end_date (or ∞)` and `month + 1 month > start_date`.
- [ ] **Step 4: Run the tests and see them pass.** Also run `uvx ruff@0.9 check` and `format --check` on the new files.
- [ ] **Step 5: Commit** `feat(utilisation): models and admin API for team billability`.

### Task 2: Calculations (pure functions)

**Files:**

- Create: `apps/web/core/services/utilisation.service.ts` (types and `UtilisationService` with `get(slug, fy?)`, `patchSettings`, `createPerson`, `updatePerson`, `deletePerson`, `createProject`, `updateProject`, `deleteProject`, `saveEntry`, matching Task 1)
- Create: `apps/web/core/components/utilisation/utilisation-utils.ts`
- Test: `apps/web/core/components/utilisation/utilisation-utils.test.ts`

**Interfaces:**

- Consumes: the Task 1 GET shape, typed as `TUtilisationYear`, `TUPerson`, `TUProject`, `TUEntry`, `TUKind`.
- Produces:
  - `fyMonths(fy: number, startMonth: number): string[]` returns 12 `"YYYY-MM-01"` strings.
  - `fyOf(day: Date, startMonth: number): number`.
  - `fyLabel(fy: number, startMonth: number): string` gives `"FY 2026-27"`, or `"FY 2026"` when startMonth is 1.
  - `availableHours(person: TUPerson, month: string, annualHours: number): number`.
  - `monthCell(person, month, entries, projectsById, settings): TMonthCell`, where `TMonthCell = { available: number; billable: number; total: number; pct: number | null; byKind: Record<TUKind, number>; forecastOnly: boolean; belowTarget: boolean; outside: boolean }`.
  - `personYear(person, months, entries, projectsById, settings, today: Date): TPersonYear`, where `TPersonYear = { available; actualBillable; forecastBillable; toDatePct: number | null; projectedPct: number | null; needed: number; neededPerMonth: number; remainingMonths: number }`.
  - `teamByMonth(months, entries, projectsById): { month: string; byKind: Record<TUKind, number>; total: number }[]`.
  - `shadeStep(pct: number | null, steps: number): number` returns -1 for null, otherwise 0..steps-1, capped.
  - `defaultForecast(month: string, today: Date): boolean`.

- [ ] **Step 1: Write the failing tests:**
  - `full year`: a person starting `2026-04-01` has `fyMonths(2026,4)` summing to `2080` (toBeCloseTo, 2). `fyMonths(2026,4)[0] === "2026-04-01"`, `[11] === "2027-03-01"`.
  - `joins mid-month`: start `2026-10-13`. October's available = `2080/12 × (weekdays 13–31 Oct ÷ weekdays in Oct)`; compute the expected value in the test with a local weekday counter. September's available is 0 and `monthCell(...).outside === true`.
  - `outside the year`: start `2027-05-01` → `personYear(...).available === 0`, `projectedPct === null`, `needed === 0`.
  - `pct and needed`: full year, target 70, delivery 100h actual in each of 6 months and presales 50h → `actualBillable === 600`, presales excluded. `needed` = `0.7×2080 − 600`. `neededPerMonth` = needed ÷ remaining months, with today = `2026-10-15` (6 remaining incl. Oct).
  - `over target`: 2000 billable hours against a 70% target → `needed === 0`, `projectedPct > 0.9`.
  - `billable override`: an internal project with `billable: true` counts.
  - `forecastOnly`: a month whose entries are all forecast → true; a mix → false.
  - `january start`: `fyMonths(2026,1)` runs from `2026-01-01` to `2026-12-01`; `fyOf(new Date("2026-03-10"),4) === 2025`; `fyLabel(2026,4) === "FY 2026-27"`.
  - `shade caps`: `shadeStep(1.4, 6) === 5`, `shadeStep(0, 6) === 0`, `shadeStep(null, 6) === -1`.
  - `teamByMonth` splits by kind and totals.
- [ ] **Step 2: Run them and see them fail.** `cd apps/web && ../../node_modules/.bin/vitest run core/components/utilisation` → fail.
- [ ] **Step 3: Implement the service and utils.** Weekdays are Mon–Fri. Dates are handled as `YYYY-MM-DD` strings in UTC, never local time.
- [ ] **Step 4: Run the tests and see them pass.** Then run oxlint and oxfmt on the files.
- [ ] **Step 5: Commit** `feat(utilisation): billability calculations`.

### Task 3: Sidebar item, route and People view

**Files:**

- Modify: `packages/constants/src/workspace.ts` (add the `utilisation` item with `href: "/utilisation/"`, ADMIN only, pinned after `timesheets`), `apps/web/core/components/workspace/sidebar/sidebar-item.tsx` (static list), `apps/web/core/components/workspace/sidebar/helper.tsx` (`Gauge` icon from lucide), `packages/i18n/src/locales/en/navigation.json` (`sidebar.utilisation: "Team utilisation"`, plus regenerating keys if the repo's script requires it), `apps/web/app/routes/core.ts`
- Create: `apps/web/app/(all)/[workspaceSlug]/(projects)/utilisation/{layout,header,page}.tsx` (copying workload's)
- Create: `apps/web/core/components/utilisation/utilisation-root.tsx` (SWR load, FY picker, tabs "People" / "Month view", settings popover for annual hours and FY start)
- Create: `apps/web/core/components/utilisation/people-table.tsx` (summary rows: avatar+name, start, target (inline edit), available, actual, forecast, projected %, need (+ per month); "+ Person" uses the member picker; rows expand to the editor)
- Create: `apps/web/core/components/utilisation/person-editor.tsx` (projects × 12 months grid of number inputs that save on blur; each cell has an A/F toggle defaulting from `defaultForecast`; cells outside employment are disabled; "+ project row")
- Create: `apps/web/core/components/utilisation/projects-dialog.tsx` (list, add, rename, kind select, billable toggle, delete with a confirm showing `entry_count`)

**Interfaces:**

- Consumes: `UtilisationService`, all of the Task 2 utils, `useMember().getUserDetails`, `useWorkspace` members, `Avatar` from `@plane/ui`, `CustomSearchSelect`.
- Produces: `UtilisationRoot({ workspaceSlug })`. `MonthView` (Task 4) is mounted from the "Month view" tab with props `{ year: TUtilisationYear; months: string[]; today: Date }`.

- [ ] **Step 1: Wire the nav, route and empty page.** A non-admin sees no sidebar item, and the page shows "Only workspace admins can see team utilisation" if opened directly (API 403).
- [ ] **Step 2: Build the people table, editor and projects dialog.** On a successful save, `mutate()` the SWR key `UTILISATION_${slug}_${fy}`. On error, show a toast and revert the cell. Below `md`, the table becomes cards (name, projected %, need) and the editor scrolls horizontally with a sticky first column.
- [ ] **Step 3: Verify.** `tsc --noEmit -p apps/web`, oxlint, oxfmt and vitest are all clean. Then run `pnpm dev` and, as admin, add a person, a delivery and a presales project, and enter hours. Projected % and Need should match a hand calculation.
- [ ] **Step 4: Commit** `feat(utilisation): Team utilisation page with people and hours`.

### Task 4: Month view heat map and team split

**Files:**

- Create: `apps/web/core/components/utilisation/month-view.tsx`
- Create: `apps/web/core/components/utilisation/utilisation-colors.ts` (the ramp: `RAMP_LIGHT: string[6]`, `RAMP_DARK: string[6]`, kind colours `KIND_COLORS: Record<TUKind, {light, dark}>`; a comment records the validator command and result)

**Interfaces:**

- Consumes: `monthCell`, `teamByMonth`, `shadeStep`, `fyMonths` and the types from Task 2.
- Produces: `MonthView({ year, months, today })`.

- [ ] **Step 1: Pick and validate the colours.** Load the `dataviz` skill. Choose a 6-step sequential single-hue ramp for light and for dark mode, plus 3 categorical colours for Delivery / Presales / Internal. Run `node <dataviz>/scripts/validate_palette.js "<hexes>" --mode light`, then `--mode dark`, on the categorical set. Everything must pass, and the results get recorded in the file comment.
- [ ] **Step 2: Build the grid.**
  - Rows are people and columns are months, plus a "Year" column.
  - Each cell shows the % (or "–") and its hours, with the background colour taken from `shadeStep` and the text in text tokens (`text-on-color` on the 3 darkest steps).
  - Forecast-only cells get a 45° hatch via `repeating-linear-gradient`. Cells below target get a small ▼ marker.
  - Hovering a cell shows a tooltip with the Delivery / Presales / Internal hours and the available hours.
  - A legend shows the ramp, hatched = forecast, and ▼ = below target.
  - The team row is a stacked bar per month in the kind colours, with a direct total label, a legend and a hover tooltip. A "Hours | %" toggle switches the cells between hours and %.
- [ ] **Step 3: Verify.** `tsc`, lint, format and vitest are clean. In `pnpm dev`, check light and dark theme and the mobile width (the grid scrolls with a sticky name column). Take a screenshot and look for label collisions.
- [ ] **Step 4: Commit** `feat(utilisation): month heat map and presales vs delivery split`.

### Task 5: Ship

- [ ] **Step 1:** Run the full backend utilisation and timesheet tests, plus `vitest` for apps/web.
- [ ] **Step 2:** Push master, then `gh run watch <id> -R osidigital-deps/plane --exit-status`. If no run starts, dispatch with `gh workflow run deploy-hades.yml -R osidigital-deps/plane --ref master`. Confirm the migration 0133 applied in the deploy log, and that `/utilisation/` loads on plane.oneenginehq.com as admin.
