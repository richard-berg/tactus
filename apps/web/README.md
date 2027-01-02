# @tactus/web

The React SPA (ADR-010). It's served from the same host as the API, so it calls `/api/v1` on its own origin through `@tactus/api-client`.

## Commands

| Command (`pnpm --filter @tactus/web …`) | What it does |
|---|---|
| `dev` | Vite dev server. `/api` is proxied to `TACTUS_API_ORIGIN` (default `http://127.0.0.1:8080`). |
| `build` | Typechecks, then writes `dist/`. |
| `build:demo [profile]` | Builds the separate read-only walkthrough from a fictional profile. |
| `preview` | Serves `dist/` with the same proxy. |
| `test` | Vitest runs pure modules and server rendering in Node, with jsdom for the browser reporting and root boundary tests. |
| `test:e2e` | Builds, then runs Playwright. Once: `pnpm --filter @tactus/web exec playwright install --with-deps chromium`. |
| `i18n:extract` | Regenerates `src/i18n/messages/en.json`. |

Only `VITE_TACTUS_*` variables reach the bundle, and none of them may be secret.

## Fictional walkthrough

Run `pnpm --filter @tactus/web build:demo` to follow a rehearsal with Copper Rail Chamber Singers. Pass a [catalog key](../../packages/synthetic/README.md) such as `quartet` to select another scenario at build time. The files in `apps/web/node_modules/.tactus-demo/` are separate from the SPA build and restricted PR previews. No server, login, API or database is needed to generate them.

View the [member walkthrough on mobile](../../docs/screenshots/demo/demo-member-390-light.png) or the [section leader walkthrough on desktop](../../docs/screenshots/demo/demo-section-leader-1280-dark.png).

The [artifact tests](demo.test.ts) check the profile boundary, file list and restrictions. The [browser test](e2e/demo.e2e.ts) serves those files in memory, switches roles by keyboard, checks the disabled controls, opens help, recovers from a missing page and runs accessibility checks.

Hosting remains an operator decision. Before activation, verify a dedicated static origin, only GET and HEAD on the generated pages and CSS, the supplied `_headers` policy, and `404.html` on unknown paths. Check that no cookies, API fallback, protected preview access or application routes are shared.

## Error reporting

**Browser reporting is disabled by default, including on the hosted domains.** The normal build omits the SDK. The [root boundary](src/app/ErrorBoundary.tsx) still shows the localized generic error page if rendering fails.

An operator-reviewed rollout would need a production build with `VITE_TACTUS_BROWSER_SENTRY_ENABLED=true` and `VITE_TACTUS_RELEASE` set to the full lowercase Git commit SHA. Only `jointactus.com` (production) and `staging.jointactus.com` (staging) can initialize reporting. Other hosts map to local and remain disabled. The build contains only a placeholder DSN. The [Worker tunnel](../edge/README.md#browser-error-tunnel) owns the optional ingest binding. Keep development, previews and Compose disabled. No workflow supplies these settings or uploads source maps here.

When enabled, [the browser SDK](src/sentry.ts) handles global errors, unhandled rejections and React boundary failures. Only sanitized error events can leave through same-origin `POST /api/_sentry`, with cookies, referrers and redirects disabled. The CSP remains unchanged. The SDK uses only linked errors, global handlers and fetch and history breadcrumbs. DOM, input, console, XHR, session tracking, Replay, Feedback and tracing are off.

[The browser redaction policy](src/redaction-policy.ts) uses the shared `redactionPolicy()` from `@tactus/observability/sentry-scrub`. That entry point keeps the Node logger and SDK out of the browser. After scrubbing, reports keep fixed error descriptions, known error types, source positions and limited navigation and fetch data. Organization slugs, unknown paths, query strings, fragments, user identity, request details, arbitrary messages and attachments are omitted or replaced. Reviewed organization page names and UUIDs can remain in paths.

After changing sensitive columns, run `pnpm generate:sensitive-keys` at the repository root and commit [the generated list](src/generated/sensitive-keys.json). Only the development script imports `@tactus/db`. It reads schema metadata and writes each distinct TypeScript property and SQL column name pair once. The script tests check for drift, and the web tests check redaction and the policy bundle.

`@sentry/browser` 10.78.2 (MIT) supplies the browser handlers and envelope transport and matches the Node SDK version. The dev dependency `jsdom` (MIT) lets [the privacy test](src/sentry.test.ts) exercise the real SDK with synthetic canaries and in-memory Fetch and console substitutes. The same probes expose the canaries with the SDK defaults. [Production bundle tests](src/sentry-build.test.ts) check both build variants without serving either one.

## Composition root

`src/main.tsx` is the only place that creates the `SystemClock`, the `QueryClient`, the API client, and the router; `src/structure.test.ts` enforces it. Components get them from `AppProviders`: `useClock()` for the time, `useApi()` for the API.

## Sign-in

On acceptance the email form at `/sign-in` advances to the same code step for known and unknown accounts. Only the router's in-memory sign-in state holds the typed address. Reloading `/sign-in/code` starts over with the same return path. The API owns the HttpOnly cookie. On either sign-in step a 429 keeps the current form and shows the wait from `Retry-After` rounded up to minutes. The [Playwright case](e2e/auth.e2e.ts) for the sixth code request captures [both states](../../docs/screenshots/sign-in/).

Use the **Passkeys** link in the account menu, on the organization picker, or on the **No organizations** page to add and remove passkeys at `/account/passkeys`. Registration requires a recent sign-in. On supported browsers, **Sign in with a passkey** uses a discoverable credential. The SPA uses `@simplewebauthn/browser` for WebAuthn JSON conversion and native prompts. Cancelling returns quietly.

The [passkey Playwright fixture](e2e/passkeys.e2e.ts) enables Chromium's CDP WebAuthn domain and adds a virtual CTAP2 authenticator with resident credentials and user verification. Both previews use `localhost` so Chromium has a valid relying-party hostname. It keeps the authenticator across sign-out and removes it to exercise cancellation. [Screenshots](../../docs/screenshots/passkeys/) and accessibility checks cover the empty list, a named passkey and the confirmation dialog.

Place every protected route under `signedIn`, which runs `beforeLoad: requireSession`. The guard uses `sessionQuery(api)`, treating 401 as a missing session. It redirects to sign-in with the current path and search in `next`. Pass any return destination through `safeNext()` to reject external URLs, controls, malformed escapes and ambiguous slashes. The shared client's middleware clears the query cache and returns to sign-in on a later 401. Sign-out and successful sign-in also clear the cache before navigation.

## Organizations and routes

| Path | Signed-in behavior |
|---|---|
| `/` | Opens the sole organization, or the last one used if still accessible. Otherwise shows the picker or a no-organizations page with sign-out. |
| `/orgs` | Lists the organizations returned by `GET /api/v1/me/orgs`. |
| `/o/$orgSlug` | Checks `OrgSlug`, looks up the slug in that list, and fetches membership by ID. The index shows the overview. Unknown, invalid and inaccessible organizations share a single page. |

The shell remembers only the slug in `localStorage['tactus:lastOrgSlug']`. Sign-out clears it. Switching always goes to the new overview. When a tab becomes visible or its window regains focus, the app confirms the session before refreshing the organization list, membership and other protected queries. If a protected route is still loading, the app restarts the navigation at the current URL so the guards cannot use replies from before the focus change. If another tab changed the session or person, the app unmounts the previous viewer’s screens, clears the cache and reloads the current URL through the route guards. The server enforces permissions on every request.

Import the shell hooks from `src/org/index.ts`. They throw outside the organization layout.

- `useOrg()` returns `{ id, slug, name, status, locale, timeZone }`. Format dates with the UI locale from `useIntl()` (person, then organization, then browser). Pass `useOrg().timeZone` explicitly to `formatInstant()`.
- `useOrgMembership()` returns the signed-in person’s `orgPersonId` and `displayName` with the optional `productionAttendance` navigation hint.
- `useOrgCapabilities()` returns a read-only set of organization-wide capabilities. `useCan(capability)` checks a single one.

Every organization query uses `queryKey: orgQueryKey(orgId, ...parts)`. This starts with `['org', orgId]`, so a switch can safely keep another organization's data in memory without reusing it (ADR-006). A source test permits just three global keys, `['session']`, `['me', 'orgs']` and `['health']`. Sign-out clears the entire cache.

## Time travel

Organization admins open [As of…](../../docs/screenshots/time-travel/picker.png) from any organization screen. The picker interprets the date and time in the organization’s zone. It previews the viewer’s time when that zone differs. The [read-only banner](../../docs/screenshots/time-travel/banner.png) shows the server-confirmed instant. Change selects another time and Exit returns to live data.

Each tab keeps only a UTC instant per organization in `sessionStorage['tactus.asOf.<orgId>']`, using the API’s canonical echo format. Reloading restores it. Blocked storage limits it to the current page. A successful sign-in, sign-out, session expiry or detected account change clears the selections.

The shared client adds `Tactus-As-Of` in RFC 3339 form to organization requests. Every transition cancels and removes queries under `orgQueryKey(orgId)` and remounts the membership and page observers. The middleware rejects late replies from a previous selection, even after returning to the same instant. A missing or mismatched echo on a successful response blocks its data. A forbidden response or a validation error at `/headers/tactus-as-of` clears the selection and displays a localized notice.

Only replay is exempt because it carries its own instant in the command body. Add an exemption to `TIME_TRAVEL_EXEMPT` in `src/time-travel/middleware.ts` only for an explicitly approved API contract that requires an independent instant. Use the lowercase HTTP method and exact OpenAPI path template, and test the header and echo behavior. An exemption never authorizes a write.

Import the hooks and controls from `src/time-travel/index.ts`. Use `useAsOfClock()` to render data relative to now. Keep session expiry, timers and picker limits on the wall clock from `useClock()`. Every command control must use `useReadOnly()` and every command button must use `CommandButton`, which disables the action and explains why. Wrap related controls in `CommandGroup` to share one visible explanation. Each button still points to that text with `aria-describedby`. The API still checks permissions at wall time and rejects writes during time travel.

## Evaluation mail

The Administration links require `admin:read`. The API enforces access on every request. Personal data is discarded when these screens close.

| Path under `/o/$orgSlug/admin/evaluation/` | What an admin can do |
|---|---|
| `outbox` | Browse captures newest first, filter by origin, and load older pages. The outbox includes captures made after the tab’s selected time. |
| `outbox/$capturedMailId` | Inspect the sender, intended recipients, headers, origin and body. Links stay plain text. The collapsed HTML source disclosure shows escaped text only. |
| `allowlist` | See which addresses can receive mail during evaluation. With `admin:write`, add an address and optional note or confirm removal. Time travel disables edits. The list has no effect in a live organization. |

**Replay a run** on the outbox requires `admin:write`. Select a report schedule or reminder rule, including an inactive one. For a relative rule, choose a production or an event within 200 days of the selected instant. The picker uses the organization’s time zone and starts at the tab’s selected instant when time traveling. Replay carries its own time in the request body. All output stays in the outbox, including for live organizations. **Show them** filters by the target ID and replay reason, so it includes earlier replays of the same target.

The event picker shows timed starts in the organization’s zone and all-day dates in the event’s zone, including the last day. Changing the replay time clears the selected event. If a future minute passes while the dialog stays open, choose **Load events** to check that time again and select a matching event. The production picker shows the start date of each production’s span in the organization’s time zone and an ID when labels still match.

During time travel, report names, availability and active states reflect the selected time. Replay uses today’s settings, so deleted schedules cannot run. To select a current schedule, exit time travel, reopen **Replay a run** and enter the past date and time there.

## People

The [directory](../../docs/screenshots/people/people-1280-light.png) at `/o/$orgSlug/people` and [profile](../../docs/screenshots/people/person-1280-light.png) at `/o/$orgSlug/people/$orgPersonId` require `people:read`. See the [mobile directory](../../docs/screenshots/people/people-390-dark.png) and [mobile profile](../../docs/screenshots/people/person-390-dark.png) in dark mode.

The directory loads all cursor pages in sequence under one organization query key. A live region reports progress and the final filtered count. The first page supplies section definitions, including parents without direct assignments. The browser orders the options by parent and filters with the server’s `matchingSectionIds`. Choose Everyone to include people without a current section. Admins can browse everyone. Other viewers see only people listed by the organization’s `directory_listing` audience. Search ignores case and accents. Family name and given name determine the local sort order. Each card is a single keyboard-accessible link with initials, a display name, optional pronouns and text labels beside section colors.

The profile uses the display name as the focused page heading. History shows the months covered by each half-open assignment in the organization’s zone. Groups and positions show their current start dates. Contact appears only for an admin who received personal data. The email and phone links require validated values, and birthdays omit the year. The profile query key includes the viewer’s admin capability and the query is discarded when the profile closes.

## Schedule

[Schedule](../../docs/screenshots/schedule/schedule-1280-light.png) at `/o/$orgSlug/schedule` requires `schedule:read`, as do [production](../../docs/screenshots/schedule/production-1280-light.png) and [event](../../docs/screenshots/schedule/event-1280-light.png) details. See the [mobile schedule](../../docs/screenshots/schedule/schedule-390-dark.png), [production](../../docs/screenshots/schedule/production-390-dark.png) and [event](../../docs/screenshots/schedule/event-390-dark.png) in dark mode.

The latest season to start in the organization’s zone stays selected through gaps. Before the first season, the chooser defaults to the earliest one. Standalone events appear under Other events if their start falls within that season. The client follows all cursor pages and splits long seasons into windows of at most 400 days.

- Production dates cover all events, including cancellations. Performance marks the last non-cancelled event. Upcoming events start after the API’s `asOf` instant. Time travel changes the split and the default season while retaining current definitions.
- The event’s date and time use its own zone. Call time appears first when provided, followed by the scheduled start and end. A viewer in a different device zone also sees their local times, including the date when it differs. Aliases such as `US/Eastern` and `America/New_York` count as the same zone. Distinct zones still show both times when their offsets happen to match. During a repeated hour, the event time includes its zone abbreviation and the viewer time includes its UTC offset, even for a call time.
- All-day events show the inclusive local dates in the event’s zone. They stay on those dates for every viewer. Text labels accompany event colors, and cancelled entries stay visible with a strike through the title and time.

## Reports and attendance policy

| Path | Permission | Use |
|---|---|---|
| `/o/$orgSlug/reports/debrief` | `attendance:read` on the event | Review the latest counted rehearsal, absences, guidance, flagged marks and the production outlook. Changing the threshold and projected absences affects only this report. |
| `/o/$orgSlug/reports/pre-rehearsal` | `attendance:read` on the event | See expected attendance by section and named response lists for the next or ongoing event. |
| `/o/$orgSlug/reports/pipeline` | Both `rosters:read` and `auditions:read` on the org | Compare the current and next productions. Admins with `admin:write` can install missing presets and move groups up or down. |
| `/o/$orgSlug/settings/attendance-policy` | `admin:write` on the org | Choose an ensemble, set the scope and at-risk settings and edit up to ten steps. The Cantori preset fills a draft. Save policy applies it. |

Administrators with org-wide attendance access can preview a threshold draft before saving. Choose a past event from the selected ensemble. [Desktop](../../docs/screenshots/threshold-impact/threshold-impact-1280-light.png) and [mobile](../../docs/screenshots/threshold-impact/threshold-impact-390-dark.png) views compare actual points at the current instant, including everyone entering or leaving each step. Names require full directory access. A changed threshold or event clears the result. Time travel and scope changes disable draft comparisons. If the selected production follows an earlier counting period, use **Version history** to compare recorded versions. If the saved ensemble period changed, reload before trying a draft again. Previews never save, send or initiate follow-up.

Expand **Try an advanced rule** in the impact panel to compare one rule with a numbered step for the selected event. Combine points, attendance percentages, consecutive absences and absence categories with AND, OR and NOT. Percentages accept three decimal places. For example, 75 means 75%. Choose **Test rule** to see the totals and, where authorized, the underlying comparisons. Editing a rule hides the previous result. Selecting a different event resets the rule. This draft is temporary and separate from the points ladder that **Save policy** writes. [Synthetic screenshots](../../docs/screenshots/attendance-rule) show both themes and widths.

**Save policy** applies the draft immediately by default. The first policy covers existing productions. Subsequent production-scoped edits leave them on their current rules. To change that, open **Change how this applies**. Choose an effective date in the organization’s time zone, select existing productions to adopt the change, or do both. The editor rejects repeated or skipped local times. The first policy must take effect by the time you save it. With organization-wide schedule access, you can select productions in the ensemble that have not been completed or cancelled. Production labels include dates in the organization’s time zone. When [names and dates coincide](../../docs/screenshots/policy-schedule/policy-duplicate-names-390-light.png), including productions with no dates, match the full production ID against the production page address. Changing the scope clears production choices. **Reset to defaults** also clears the date. [Synthetic examples](../../docs/screenshots/policy-schedule) show the controls and history at both widths.

Saving refreshes the effective policy. With `admin:read`, expand **Version history** to see when each version was recorded and when it takes effect, including future versions. This list describes the ensemble’s policy history. The debrief accounts for individual production adoption. Previews use current attendance regardless of the chosen date. Scheduling and adoption never send messages.

To compare recorded rules with organization-wide attendance access, open **Version history**, choose an **Alternative version** and select a past event. **Compare version** shows the counting periods and everyone entering or leaving each step. It uses the effective policy for that event, which can differ from the ensemble policy. This works in time travel and includes scheduled changes already recorded by the selected instant. Unsaved edits and dates in the editor have no effect on this comparison. Changing either selection clears the result. See [desktop and mobile examples](../../docs/screenshots/policy-comparison).

The web entry point configures Zod in interpreter mode before importing schemas. This avoids runtime code generation under the existing Trusted Types policy.

Both attendance reports accept `?event=<UUID>` and show the event’s local date and time. The picker loads all pages of authorized counted events, showing the most recently ended first for debriefs and the earliest start first for upcoming events. Refocusing the window rechecks access to both the picker and the selected event. Group-scoped attendance readers can see every section. The browser presents server counts and exact point strings. Reports exclude email addresses, notes and reasons for leave. Guidance appears as plain text.

If a saved pipeline group becomes invalid, the page explains how an administrator can [replace the section list](../api/README.md#next-production-pipeline) with valid groups. The app leaves the saved list intact. Pipeline and policy writes are never queued for replay on reconnect.

Time travel refetches each view. The policy editor and pipeline actions become read-only. The editor shows the policy effective at the selected instant. Version history excludes changes recorded after that instant. Earlier rules for a migrated policy are unavailable before its baseline. Historical debriefs use the applicable policy and attendance at the selected instant. The [Playwright cases](e2e/reports.e2e.ts) capture desktop and mobile screenshots for all four pages and a rejected ladder step.

## Attendance warnings

The [dialog](src/attendance/AttendanceWarning.tsx) is an isolated #381 interaction. No operation, route, permission or notification is enabled. The operator still needs to choose which changes can trigger a warning and who receives the notices.

The [browser test](e2e/attendance-warning.e2e.ts) uses a fictional change and policy. See the [desktop warning](../../docs/screenshots/attendance-warning/attendance-warning-1280-light.png), [mobile warning](../../docs/screenshots/attendance-warning/attendance-warning-390-dark.png) and [retry](../../docs/screenshots/attendance-warning/attendance-warning-retry-390-light.png). Cancel and Escape dismiss the warning. Continue acknowledges it in one click. Closing after submission cannot retract an in-flight operation. A lost response retries the same operation. Stale or denied requests require a fresh view.

Before integration, bind an immutable proposed command and its exact input to a server-issued operation ID. Replace the decision ID whenever the applicable policy, evaluated facts or displayed warning changes. Supply only permitted display text. Keep these values request-local. The [binding check](../../packages/domain/src/attendance-warning.ts) compares the two submitted IDs with the issued record and a fresh server evaluation. The IDs are directory data and confer no authority.

Recheck the tenant, actor, affected person and current permissions on the wall clock in the authorized command transaction. A revoked grant must deny, a foreign resource must return 404, and historical views remain read-only. Commit the operation, audit entry and notification intent together under a unique tenant and operation key. Handle concurrent submissions and lost responses through that same key. Resolve configured leaders or administrators privately and apply normal delivery controls. Durable storage, domain events and delivery remain pending.

## Production roster and attendance

Open a production from Schedule to see its [roster](../../docs/screenshots/rosters/roster-1280-light.png) with `rosters:read` or [attendance](../../docs/screenshots/rosters/attendance-1280-light.png) with `attendance:read`. Production and event detail links work for an assigned production manager even without organization-wide schedule access. Both the production page and direct roster and attendance routes use the access flags returned by the production detail API. Profiles show active productions to viewers with roster access for that person. The [mobile roster](../../docs/screenshots/rosters/roster-390-dark.png) groups people by their effective section for this production, then by family name. Each chip names the organization’s roster state. Expand a date count to see event overrides or open **Off the roster** to see the remaining people.

The [mobile attendance table](../../docs/screenshots/rosters/attendance-390-dark.png) scrolls in its own labelled region. Press Tab to focus it and use the arrow keys to scroll. The [event headings and names stay in view](../../docs/screenshots/rosters/attendance-scrolled-390-dark.png). The caption gives the production and as-of date. Column headers identify events in their local zones, group headers span sections and row headers identify people. Each cell’s accessible name includes the person, event and full values.

- RSVP records intent. **Y**, **N**, **?**, **P** and **V** stand for yes, no, maybe, partial and virtual.
- Attendance uses the first three characters of the organization’s value. The abbreviation title and legend give its full name. A leave mark includes **(leave)**.
- **Unmarked** means a person who was on the roster when a tracked event started has no mark when it ends. If the production was cancelled, only events that started before cancellation can show this flag. Later roster changes affect the displayed category but leave that expectation intact. This counts as an absence under R3. The table shows no score.
- Off-roster cells are muted. Once an event starts, screen readers announce the roster status with its as-of date and time. Someone who left after rehearsal can be off that roster and still have an **Unmarked** flag for a rehearsal they were expected to attend. Cancelled dates show a dash. Upcoming dates and events without attendance tracking show only RSVPs. A pre-recorded mark, including leave, becomes visible in the grid when the event starts.
- Time travel hides later marks and replies. Imported RSVPs remain visible at every instant. The grid includes people with visible responses even when they have no roster entry. Neither RSVP notes nor attendance notes are included.

## Import wizard

The **Import** entry under Administration requires `admin:write`. The route `/o/$orgSlug/admin/import` opens source setup if the profile or sources are missing, resumes an active run, or opens history. The server enables each connector per organization. The browser validates the site origin and determines active and cancellable states with the shared `@tactus/domain/import-wizard` module.

Source settings and credentials are submitted separately. The credential form shows the destination and sends the displayed ChoirGenius site as `expectedBaseUrl`. If another admin changed that site, reload the source and verify the new destination before entering credentials again. A credentials PUT clears the uncontrolled fields before waiting for the response. A successful save queues a connection check. The client uses a direct request so Query never stores its variables. The [Playwright fixtures](e2e/fixtures/imports.ts) intercept every API request. Only the test build records whether a synthetic credential marker ever reached a query or mutation cache.

The run and review pages share `runQuery()` in [features/import](src/features/import/queries.ts). It polls active runs every two seconds while visible. The preview shows planned counts and outstanding decisions. The review landing page lists pending, decided and suggested counts by kind. Open **People**, **Structure**, **Schedule** or **Values** to edit proposals. Expand **Also applied** to check optional suggestions. **Reset to suggestion** removes a saved choice. The run page enables Commit when no decisions remain.

The [editors](src/features/import/review/) follow all review cursors in one organization-scoped query that expires on unmount. Drafts, searches and decisions stay in memory. The editor confirms the signed-in session and checks each proposal and saved answer before a save or reset. Bulk approval posts up to 500 pending defaults at once and rechecks the remaining items after each remap. If an item changes, review the new details before continuing. A resolved conflict stays in place until you leave the view. Each save or reset includes the review revision from the last check. If another admin completes a remap before the write, the server rejects it and the editor refreshes the proposals. A grid assignment also requires the revision shown when you chose the person.

Update the API before the web app. The editor needs `reviewRevision` on review responses to enable writes. Older clients can omit `expectedReviewRevision` and lack this protection.

On **People**, **Go to the first pending decision** skips completed cards while preserving their reset actions. For an unmatched person choose **Import**, **Skip** or **Link to…**. Search by name or email, compare the source records and choose the person to link. Search stays in the browser. The picker reads a separate directory for this viewer, organization and run, then checks the target’s key and revision again before submitting the choice.

On **Grid rows**, choose a suggested person or **Search all people** by name or email when a nickname or spelling difference hides a match. Check the source and contact details before assigning the row. A row already linked to an account can only be assigned to that person or dropped. If a saved assignment no longer appears in the suggestions or directory, its source key remains visible.

On **Schedule**, select a production to see its assigned season, original Monday column or ChoirGenius event cluster, and event dates, titles, types and weights. Saving a production refreshes event assignments and the standalone count. Older previews can lack person linking or event details. If the assigned season is unavailable, the timeline labels the season containing the end date because the board year may place the production in another season.

Vite selects the decision field definitions from the generated OpenAPI contract. New fields need localized labels and a supported widget, otherwise the editor shows the original proposal and allows only its supplied suggestion. Email previews, skipped attendance entries and counts of unplaced events are informational.

Committed runs show final outcomes. In evaluation, history offers **Wipe and re-import** after a successful import or a failed import with a committed batch. The wizard checks `requiresWipe` across all pages of run summaries. With no committed data an admin can retry from sources. The server checks the exact typed slug and eligibility again before starting a replay.

Keep the wipe notice visible on both the run and review pages. An admin returning to a replay needs to know when **Commit** or saving the last answer can delete evaluation data. The [wipe transaction](../../packages/import/README.md#wipe-and-re-import) can succeed before the run returns to review or fails. Both pages use `wipedAt` to show when the deletion happened in the organization’s time zone.

## Adding a screen

1. Write the page in `src/routes/`. Use `<PageHeading org={useOrg().name} />` to focus the heading and set the localized browser title. Define request options with `queryOptions()` like `src/org/queries.ts`.
2. In `src/router.tsx`, create the route under `pages`, set `staticData.title` to the page message descriptor and add the route to `pages.addChildren()`. For restricted screens set `beforeLoad: requireCapability('admin:write')` with the appropriate capability.
3. In `src/shell/nav.ts`, add a unique kebab-case `id`, the full `to` path under `/o/$orgSlug`, the label message, `requires` (the same capability or `null`), `group` (`main`, `reports` or `admin`) and numeric `order`. Only register working screens.
4. Cover the page in Playwright with axe, keyboard, pseudo-locale, CSP and reflow checks. See `e2e/organizations.e2e.ts` and `e2e/pages.e2e.ts`.

For a notice, add `{ id, order, Component }` to `shellBanners` in `src/shell/banners.ts`. The component runs inside the organization layout and returns `null` when inactive. The Notices region disappears when empty.

## Adding a message

Declare it with `defineMessages()` next to its use, with a dotted lowercase `id` (`home.try-again`), a `defaultMessage`, and a `description`. Run `i18n:extract` and commit `en.json`. Never join sentences from parts; use ICU placeholders and plurals. Mark user data, org data, and the product name with `data-i18n-exempt`.

API problems are localized in `src/problems.ts` from `type`, never `title` or `detail`. A new slug in `apps/api/src/problems.ts` needs a message there, or it reads as "Something went wrong."

## Adding a formatter

Add a pure function to `src/format/` over Temporal values or `Intl`, taking the locale (and the time zone, for instants) explicitly. Test it against literal strings. Never use `Date`.

## Layout

Use logical utilities (`ms-`, `pe-`, `start-`, `text-end`); a source test refuses physical ones. Colors, type, and the minimum tap target come from [`@tactus/ui-tokens`](../../packages/ui-tokens/README.md). `components.json` configures shadcn's CLI; adapt what it copies to our tokens and logical utilities.

ESLint runs `react-hooks` and `formatjs` here, and bans `dangerouslySetInnerHTML`, `innerHTML`, and the other raw-HTML sinks. `srcDoc` must be a JSX attribute, beside a literal `sandbox` without `allow-scripts` or `allow-same-origin`, and with no spread on the element. That ban is a hard rule: no comment can turn it off. `eslint-plugin-jsx-a11y` isn't installed: it doesn't support ESLint 10 yet. Axe in Playwright covers accessibility meanwhile.

## The pseudo-locale check

A build with `VITE_TACTUS_PSEUDO_LOCALE=true` also supports `en-XA`, an accented copy of English that `@formatjs/cli` generates (`pseudo-plugin.ts`), and `?locale=en-XA` selects it. `expectNoUnlocalizedText()` then fails on any visible text, `aria-label`, `title`, `alt`, or `placeholder` without an accented letter, so a string that bypasses the catalog shows up. Production builds don't include it. The Playwright setup makes this second build in `node_modules/.tactus-pseudo-dist`, which also holds the test-only `/test-health` probe and guarded `/o/$orgSlug/test-admin` route. Neither route ships in production.

## Playwright

`e2e/stack.ts` starts the real API (`apps/api/src/main.ts`), with its log in `test-results/api.log`, and `vite preview` in front of it. Chromium runs at 1280×800 and 390×844, each light and dark.

The stack uses a fresh migrated Postgres database and Mailpit. The API gets only the app URL, and `e2e/seed.ts` uses `seed(migratorUrl, appUrl)` to create Synthetic Alpha, Beta and Chorale. The operator administers all three. Alpha and Chorale each have a member login. A separate account has no organization. Chorale uses the tiny synthetic generator with an accented name and a previous section for testing. Schedule tests use time travel to verify the default season in October 2026 and in the preceding summer gap. Tests that need a particular concert in the live view explicitly select its fixture season. Workers do not run. Use `messagesTo(address)` before sending and pass its count as `latestCode(address, {after})` to wait for the next captured code. The projects run one at a time because only the newest code for an account works.

Import `test` from `e2e/fixtures.ts`:

- Every test fails on a CSP violation, console error, or uncaught exception. A test that causes one on purpose adds a pattern to `problems.expected`.
- `expectAccessible(page, name)` runs axe (WCAG 2.0 to 2.2, A and AA) and saves `test-results/screenshots/<name>-<project>.png`.
- `expectNoUnlocalizedText(page)` and `expectNoHorizontalScroll(page)`.

The [evaluation suite](e2e/evaluation.e2e.ts) uses Chorale’s gate capture with synthetic tracking markup, reminder rules and a pre-rehearsal report. Its allowlisted test copy goes only to the disposable Mailpit server. A separate Synthetic Live administrator exercises the full allowlist and the live notices.

CI's `e2e` job uploads `test-results/` as an artifact.

## Content security policy

The browser imports `OrgSlug` from `@tactus/domain/org-slug`, the season helpers from `@tactus/domain/seasons` and policy settings from `@tactus/domain/attendance-policy-settings`. Loading the full domain entry point initializes unrelated object schemas, which triggers Zod's dynamic code probe under Trusted Types. Type-only imports can still use `@tactus/domain`. The non-modal Radix menus avoid the inline style tag used for scroll locking.

[security-headers.ts](security-headers.ts) defines the production policy. Vite emits `dist/_headers` for static delivery. End-to-end tests run the production build through `vite preview` with the same headers. Trusted Types and `style-src 'self'` are enforced there. The development server omits the policy because hot reload injects inline scripts.

To add an origin, edit only the directive that needs it in `SPA_CSP`, update the directive contract test and explain the change in the PR. Relaxing browser trust boundaries requires operator review (ADR-020).
