# Team utilisation — design

## Why

Workspace admins track each person's billability over the financial year (April–March) against a personal target, and see how the team's hours split between presales and delivery. Today that lives outside Plane.

## What

A new **Team utilisation** item in the workspace sidebar, next to Team workload and Timesheets.

- **People:** you add workspace members to the page. Each person has a start date, an optional end date and a target billability % (default 70).
- **Projects:** a simple list of names. Each project has a type, **Delivery**, **Presales** or **Internal**, plus a billable flag. Delivery projects are billable by default and the other types are not; the flag can be overridden per project.
- **Entries:** hours per person, per project, per month. Each entry is marked **actual** or **forecast**. Past months default to actual and future months to forecast; you can change either.
- **Year:**
  - The financial year starts in April (a workspace setting) and a full year is 2080 hours (also a workspace setting), so a month is 2080/12.
  - The month a person joins counts only the share of its weekdays from their start date; the month they leave counts only the weekdays up to their end date.
- **Per person, for the selected year:**
  - **Available** hours.
  - **Billable to date**, from actual entries.
  - **Projected billability**: (actual + forecast billable hours) ÷ available hours.
  - **Hours still needed** to reach the target: target × available − (actual + forecast billable). It is also shown per remaining month.
- **Month view:**
  - A grid of people × months. Cell shade is one hue, light to dark as billability rises.
  - Each cell shows its % and hours; hovering shows the Delivery / Presales / Internal split.
  - Months below the person's target get a marker. Forecast-only months are hatched. Months outside someone's employment show "–".
  - A team row shows a stacked bar per month of Delivery / Presales / Internal hours, with totals.
- **Who sees it:** workspace admins only, both to view and to edit.

## Non-goals

- No link to timesheets or logged work: hours here are only what is typed in.
- No Plane-project mapping. Projects here are their own list.

## Approach

There's one sensible way to build this: new workspace-scoped tables and endpoints in the API, plus a page in the web app, built the same way as Timesheets and Team workload. A spreadsheet import was considered; it would lose the per-cell editing and the targets, so it was not chosen.

## Builder's calls

- **Models:** `UtilisationSetting` (one per workspace), `UtilisationPerson`, `UtilisationProject`, `UtilisationEntry`, unique on (person, project, month).
- **API:** one GET returns everything for a financial year. Upserts and deletes are per object. The calculations live in the web app as pure functions with unit tests.
- **Colours:** come from the dataviz method: a sequential single-hue ramp, validated, with separate steps for light and dark.
