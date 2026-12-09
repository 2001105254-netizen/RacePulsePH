# Race Configuration Registration Redirection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a toggleable external registration redirection link to Race Setup that routes all public, runner, QR, and `?register=<raceId>` registration actions to the configured URL while blocking bypassed in-app registrations and payments at the Firestore and Cloud Functions boundaries.

**Architecture:** Store `registrationRedirectEnabled` and `registrationRedirectUrl` on `races/{raceId}`, centralize URL resolution and external navigation in `src/lib/raceRegistration.ts`, keep Registration QR codes pointed at `https://racepulseph.com/?register=<raceId>` with immediate redirect resolution in `src/App.tsx`, and enforce the redirect lock in generated `firestore.rules` and `functions/payments-service.js`.

**Tech Stack:** React 19, TypeScript 5.8, Vite 6, Tailwind CSS 4, Firebase JS SDK 12 (`firebase/firestore`), Firebase Rules Unit Testing (`@firebase/rules-unit-testing`), Node `node:test` + `tsx`, Playwright.

**Spec:** [2026-12-09-race-registration-redirect-design.md](file:///c:/Users/patri/Desktop/Holy%20folder/RacePulsePH/RacePulsePH/docs/superpowers/specs/2026-12-09-race-registration-redirect-design.md)

## Global Constraints

- Zero em dashes (`U+2014`) in UI copy, comments, tests, or docs; use commas, periods, colons, or parentheses.
- Only `http://` and `https://` URLs up to 2048 characters (`safeExternalUrl` / `isSafeHttpUrl`) may be stored or opened; always open new tabs with `noopener,noreferrer`.
- No new npm packages, collections, or standalone services.
- Keep `44px` (`min-h-11`) touch targets, WCAG AA contrast, semantic `<label>`/`aria-describedby`, and light/dark desktop (`1440x900`) + mobile (`390x844`) responsive parity.
- Never pass `--no-verify` on commits; run `npm run generate:access` whenever editing `scripts/build-access-rules.cjs` or `scripts/firestore-base.rules`.
- Before writing framework/SDK code, verify Firebase JS SDK v12 (`getDoc`, `deleteField`) and React 19 patterns via Context7 (`resolve-library-id` -> `query-docs`).

## Review Focus

1. **Unsafe URL schemes & length overflow** (`javascript:alert(1)`, `data:text/html,...`, `example.com/no-scheme`, > 2048 chars): rejected by client validation, `getRaceRegistrationRedirectUrl`, `openExternalRegistrationUrl`, and Firestore `isSafeHttpUrl` rules. (Pinned in Tasks 1 and 2.)
2. **Closed, completed, or Mystery race with stale redirect enabled**: `getRaceRegistrationRedirectUrl` must return `undefined` when `registrationOpen === false`, `completedAt` is set, `registrationCloseDate < today`, or `isMysteryRace === true`. (Pinned in Task 1.)
3. **Collaborator permission boundary (`race.registration` without `payment.configure`)**: toggling redirection on an existing paid race must only patch `registrationRedirectEnabled` / `registrationRedirectUrl` without mutating payment fields, while rules and `payments-service.js` still reject in-app registrations and payments. (Pinned in Tasks 2 and 3.)
4. **Popup-blocked WebView / mobile browser fallback**: if `window.open(url, '_blank', 'noopener,noreferrer')` returns `null`, `openExternalRegistrationUrl` falls back to `window.location.assign(url)` so tapping Register never silently dead-ends. (Pinned in Task 1.)
5. **Cold `?register=<raceId>` deep link for redirected vs non-redirected races**: guest or signed-in visitors hitting `/?register=<raceId>` on an open redirected race redirect directly without forced RacePulsePH signup; closed/missing/non-redirected races keep existing behavior. (Pinned in Task 4.)

---

### Task 1: Schema, Redirect Helper & Payment Mode Summary

**Files:**
- Modify: `src/types.ts:263-279`
- Modify: `src/lib/raceRegistration.ts:1-18`
- Modify: `src/lib/runnerRegistrationGuide.ts:56-95`
- Modify: `package.json:23` (add new `.test.ts` file to `npm test`)
- Create: `tests/race-registration-redirect.test.ts`

**Interfaces:**
- Consumes: `safeExternalUrl(value?: string): string | undefined` from `src/lib/liveBroadcast.ts`; `Race` from `src/types.ts`.
- Produces:
  - `Race.registrationRedirectEnabled?: boolean` and `Race.registrationRedirectUrl?: string` in `src/types.ts`.
  - `MAX_REGISTRATION_REDIRECT_URL_LENGTH = 2048` in `src/lib/raceRegistration.ts`.
  - `validateRegistrationRedirectConfig(enabled: boolean, rawUrl?: string): { ok: true; normalizedUrl: string } | { ok: false; error: string }` in `src/lib/raceRegistration.ts`.
  - `getRaceRegistrationRedirectUrl(race: Race | null | undefined, today?: string): string | undefined` in `src/lib/raceRegistration.ts`.
  - `openExternalRegistrationUrl(rawUrl: string, win?: Pick<Window, 'open' | 'location'>): boolean` in `src/lib/raceRegistration.ts`.
  - `resolveDeepLinkRegistrationRedirect(race: Race | null | undefined, today?: string): string | undefined` in `src/lib/raceRegistration.ts`.
  - `RacePaymentModeSummary.mode`: `'online' | 'manual' | 'free' | 'external'` in `src/lib/runnerRegistrationGuide.ts`.

- [ ] **Step 1: Write the failing test**

Create `tests/race-registration-redirect.test.ts` covering:
- `getRaceRegistrationRedirectUrl`: returns normalized URL when open + enabled + valid `https://` or `http://`; returns `undefined` when disabled, missing/blank URL, unsafe scheme (`javascript:alert(1)`, `data:text/html,hi`, `ftp://x.com`), over 2048 chars, `registrationOpen === false`, `completedAt` set, past `registrationCloseDate`, or `isMysteryRace === true`.
- `validateRegistrationRedirectConfig`: requires valid `http(s)` URL (<= 2048 chars) when enabled; allows empty string when disabled; rejects invalid URL syntax or unsafe schemes even when disabled if non-empty; rejects whitespace inside URL (`https://example.com/a b`).
- `openExternalRegistrationUrl`: calls `win.open(safeUrl, '_blank', 'noopener,noreferrer')` and returns `true`; when `win.open` returns `null`, calls `win.location.assign(safeUrl)` and returns `true`; returns `false` without navigating for unsafe URLs.
- `summarizeRacePaymentMode`: returns `{ mode: 'external', badgeLabel: 'External Link', ... }` when `registrationRedirectEnabled` is true with a valid URL, even if `onlinePaymentEnabled` or `manualPaymentEnabled` is also true.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test tests/race-registration-redirect.test.ts`
Expected: FAIL because exported functions and `Race` fields do not exist yet.

- [ ] **Step 3: Implement schema fields, redirect helpers, and payment mode summary**

- Add `registrationRedirectEnabled?: boolean;` and `registrationRedirectUrl?: string;` to `Race` in `src/types.ts` right below `registrationCloseDate`.
- Implement `MAX_REGISTRATION_REDIRECT_URL_LENGTH`, `validateRegistrationRedirectConfig`, `getRaceRegistrationRedirectUrl` (explicitly checking `!race.completedAt`, `isRaceRegistrationOpen(race, today)`, `race.registrationRedirectEnabled === true`, max length <= 2048, and no internal whitespace), `openExternalRegistrationUrl`, and `resolveDeepLinkRegistrationRedirect` in `src/lib/raceRegistration.ts`.
- Update `summarizeRacePaymentMode` in `src/lib/runnerRegistrationGuide.ts` to accept `Pick<Race, 'onlinePaymentEnabled' | 'manualPaymentEnabled' | 'registrationRedirectEnabled' | 'registrationRedirectUrl'>` and return `mode: 'external'` first when active.
- Append `tests/race-registration-redirect.test.ts` to the `npx tsx --test` list in `package.json`.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx tsx --test tests/race-registration-redirect.test.ts tests/race-modes.test.ts tests/runner-registration-guide.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add src/types.ts src/lib/raceRegistration.ts src/lib/runnerRegistrationGuide.ts tests/race-registration-redirect.test.ts package.json
git commit -m "feat(race): add registration redirect helpers and schema fields"
```

---

### Task 2: Firestore Security Rules & Payments API Enforcement

**Files:**
- Modify: `scripts/build-access-rules.cjs:160-204`
- Modify: `scripts/firestore-base.rules:755-775`
- Regenerate: `firestore.rules` (via `npm run generate:access`)
- Modify: `functions/payments-service.js:338-346,440-446,858-867`
- Modify: `tests/access-rules.test.cjs`
- Modify: `tests/payments-api.test.cjs`

**Interfaces:**
- Consumes: `Race.registrationRedirectEnabled`, `Race.registrationRedirectUrl` from Task 1; existing `isSafeHttpUrl(url)` in `scripts/firestore-base.rules:149`.
- Produces:
  - Generated `firestore.rules` validating `registrationRedirectEnabled` / `registrationRedirectUrl` on `races/{raceId}` and blocking `runners/{regId}` self-registration when `race.get('registrationRedirectEnabled', false) == true`.
  - `paymentsApi` HTTP `400` rejection (`'Registration for this race uses an external link.'`) on `/coupons/preview`, `/checkout`, and `/manual-register` when `race.registrationRedirectEnabled === true`.

- [ ] **Step 1: Write failing backend & RBAC rules tests**

- In `tests/payments-api.test.cjs`: add tests verifying `POST /coupons/preview`, `POST /checkout`, and `POST /manual-register` all return HTTP `400` when the target race has `registrationRedirectEnabled: true` (even when `onlinePaymentEnabled: true` or `manualPaymentEnabled: true`).
- In `tests/access-rules.test.cjs`: add a test suite `races/{raceId} validates registrationRedirectEnabled/Url, race.registration permission, and blocks self-registration` verifying:
  - Create succeeds with `registrationRedirectEnabled: true` + valid `https://` URL (and with `registrationRedirectEnabled: false` + `''`).
  - Create fails when `registrationRedirectEnabled: true` with missing, empty, or `javascript:` URL, or non-bool flag.
  - Update succeeds for organizer/admin with `race.registration` (including a collaborator with `race.registration` and without `payment.configure` toggling redirection on a race that already has `onlinePaymentEnabled: true`).
  - Update fails for an account lacking `race.registration`, or with invalid URL / `registrationRedirectEnabled: true` without valid URL.
  - Runner self-registration create on `runners/{uid}_{raceId}` fails when `race.registrationRedirectEnabled == true` (both free and manual-payment races).

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `node --test tests/payments-api.test.cjs` and `npm run verify:rbac`
Expected: FAIL on the new redirect test cases.

- [ ] **Step 3: Update rules generator, base rules, and `payments-service.js`**

- In `scripts/build-access-rules.cjs` (`match /races/{raceId}`):
  - `allow create`: validate `(!('registrationRedirectEnabled' in request.resource.data) || request.resource.data.registrationRedirectEnabled is bool)`, `(!('registrationRedirectUrl' in request.resource.data) || request.resource.data.registrationRedirectUrl == '' || isSafeHttpUrl(request.resource.data.registrationRedirectUrl))`, and `(!(request.resource.data.get('registrationRedirectEnabled', false) == true) || (permission('race.registration') && isSafeHttpUrl(request.resource.data.get('registrationRedirectUrl', ''))))`.
  - `allow update`: add `'registrationRedirectEnabled','registrationRedirectUrl'` to `affectedKeys().hasOnly([...])`; gate `changed(['registrationRedirectEnabled','registrationRedirectUrl'])` on `permission('race.registration')`; validate boolean type (`!('registrationRedirectEnabled' in request.resource.data) || request.resource.data.registrationRedirectEnabled is bool`), safe URL when non-empty (`request.resource.data.get('registrationRedirectUrl', '') == '' || isSafeHttpUrl(request.resource.data.registrationRedirectUrl)`), and whenever either field changes and `request.resource.data.get('registrationRedirectEnabled', false) == true`, require `isSafeHttpUrl(request.resource.data.get('registrationRedirectUrl', ''))`.
- In `scripts/firestore-base.rules` (`selfRegistrationWithRaceAndRole`): add `&& race.get('registrationRedirectEnabled', false) != true`.
- Run `npm run generate:access` to regenerate `firestore.rules`.
- In `functions/payments-service.js`: reject `race.registrationRedirectEnabled === true` with `throw new HttpError(400, 'Registration for this race uses an external link.');` in coupon preview, checkout, and manual registration handlers.

- [ ] **Step 4: Run verification suite**

Run: `node --test tests/payments-api.test.cjs && npm run verify:rbac && npm run lint:functions && npm run functions:parity`
Expected: PASS (exit code 0 across all four commands).

- [ ] **Step 5: Commit**

```bash
git add scripts/build-access-rules.cjs scripts/firestore-base.rules firestore.rules functions/payments-service.js tests/access-rules.test.cjs tests/payments-api.test.cjs
git commit -m "feat(security): enforce race registration redirect in rules and payments API"
```

---

### Task 3: Race Setup Configuration UI & Registration QR Dialog

**Files:**
- Modify: `src/components/RaceSetupPanel.tsx:160-260,318-475,638-725,810-910,1295-1415,1702-1905,2958-2982`

**Interfaces:**
- Consumes: `validateRegistrationRedirectConfig`, `getRaceRegistrationRedirectUrl`, `MAX_REGISTRATION_REDIRECT_URL_LENGTH` from `src/lib/raceRegistration.ts`; `Race` from `src/types.ts`.
- Produces: Race Setup form controls (`registrationRedirectEnabled` checkbox + `registrationRedirectUrl` input), draft persistence, incremental patch save, payment bypass notice, and QR dialog external-redirect status indicator.

- [ ] **Step 1: Verify Context7 React 19 & Firebase Firestore docs (per global rule)**

Run Context7 `resolve-library-id` + `query-docs` for `firebase` (`deleteField` / `updateDoc`) and `react` (form state/accessibility) before editing `src/components/RaceSetupPanel.tsx`.

- [ ] **Step 2: Wire form state, draft persistence, edit load, reset, and save patch**

- Add `registrationRedirectEnabled: boolean` and `registrationRedirectUrl: string` to `RaceSetupDraftData`, component `useState` hooks, `setupSnapshot` + deps, `useFormDraft.onRestore`, `resetForm`, and `startEdit`.
- In `handleSave`:
  - Call `validateRegistrationRedirectConfig(registrationRedirectEnabled, registrationRedirectUrl)`; on `!result.ok`, call `return setError(result.error)`.
  - Gate the payment-only save checks (`onlinePaymentEnabled || manualPaymentEnabled` price check and `manualPaymentInstructions` check) with `!registrationRedirectEnabled && (...)` so toggling redirection on an existing race never blocks saving.
  - In `record: Race`, include `...(registrationRedirectEnabled ? { registrationRedirectEnabled: true } : {})` and `...(result.normalizedUrl ? { registrationRedirectUrl: result.normalizedUrl } : {})`. Note: when updating an existing race where `registrationRedirectEnabled` was previously `true` and is now unchecked, `existingMap['registrationRedirectEnabled']` is `true` while `recordMap['registrationRedirectEnabled']` is `undefined` -> existing patch loop emits `deleteField()` (cleanly handled by Task 2's rules!). Also preserve existing `onlinePaymentEnabled` / `manualPaymentEnabled` untouched unless explicitly edited by a user with `payment.configure`.

- [ ] **Step 3: Render Race Setup UI controls, payment bypass notice, and QR modal indicator**

- Inside the **Registration status** `glass-inset` card (`src/components/RaceSetupPanel.tsx:1702-1726`), add a bordered subsection:
  - Checkbox `Use external registration link` (`id="race-setup-redirect-enabled"`, disabled when `(!!editingId && !can('race.registration'))`).
  - Helper text explaining that when checked, clicking Register and scanning the event registration QR redirect runners to the configured link instead of RacePulsePH's built-in registration form.
  - Conditional/always-visible URL input (`id="race-setup-redirect-url"`, `type="url"`, `maxLength={MAX_REGISTRATION_REDIRECT_URL_LENGTH}`, `placeholder="https://example.com/register"`, `required={registrationRedirectEnabled}`) shown when `registrationRedirectEnabled` is checked OR when `registrationRedirectUrl` has a saved value (so organizers can inspect/clear a preserved URL), disabled when `!!editingId && !can('race.registration')`.
  - If `registrationRedirectEnabled` is true and `registrationRedirectUrl` is valid, show a compact preview link (`Open test link` with `target="_blank" rel="noopener noreferrer"`).
- Inside the Payment card (`src/components/RaceSetupPanel.tsx:1817-1901`): when `registrationRedirectEnabled` is true, render a concise amber info notice ("In-app online and manual payments are bypassed while an external registration link is enabled. Your saved payment settings are kept if you turn redirection off later.") and disable the payment checkboxes while active.
- Inside the **Event registration QR** modal (`src/components/RaceSetupPanel.tsx:2958-2981`): keep `registrationUrl(qrRace.id)` (`https://racepulseph.com/?register=<raceId>`) as the QR value so printed posters remain evergreen, and when `getRaceRegistrationRedirectUrl(qrRace)` is truthy, display a crisp badge/note showing `Redirects to: <url>` below the QR link.

- [ ] **Step 4: Type-check and lint**

Run: `npm run lint && npm run lint:code`
Expected: PASS (exit code 0).

- [ ] **Step 5: Commit**

```bash
git add src/components/RaceSetupPanel.tsx
git commit -m "feat(race-setup): add external registration redirect toggle and URL input"
```

---

### Task 4: Public, Runner & Deep-Link Registration Routing

**Files:**
- Modify: `src/App.tsx:290-310,662-686,840-855,1140-1149`
- Modify: `src/components/PublicRaceLanding.tsx:1080-1088,1495-1507,2048-2064`
- Modify: `src/components/PublicRaceResults.tsx:244-308`
- Modify: `src/components/runner/RunnerHomePanel.tsx:290-305,720-732,825-838,1194-1206`
- Modify: `src/components/runner/RunnerAllRacesPanel.tsx:185-198,728-740`
- Modify: `src/components/runner/RunnerExplorePanel.tsx:346-356`
- Modify: `src/components/runner/RunnerEventsPanel.tsx:850-865,1223-1251,1870-1985,3210-3228,3480-3495,3668-3685,3825-3838`
- Modify: `src/components/RunnerDashboard.tsx:2665-2676`
- Modify: `tests/race-registration-redirect.test.ts` (add deep-link helper tests)

**Interfaces:**
- Consumes: `getRaceRegistrationRedirectUrl`, `openExternalRegistrationUrl`, `resolveDeepLinkRegistrationRedirect` from `src/lib/raceRegistration.ts`; `getSharedRacesSnapshot` from `src/lib/racesStore.ts`; `doc`, `getDoc` from `firebase/firestore`.
- Produces: Consistent external redirect on every Register button across guest and signed-in views, external-link icon cue + sr-only label, external handoff fallback in `RunnerEventsPanel`, and immediate `?register=<raceId>` auto-redirect in `src/App.tsx`.

- [ ] **Step 1: Add failing test for deep-link redirect resolution**

Extend `tests/race-registration-redirect.test.ts` with assertions for `resolveDeepLinkRegistrationRedirect`:
- Returns external URL when `?register=<raceId>` matches an open race with `registrationRedirectEnabled: true` and valid URL.
- Returns `undefined` when race is missing, closed, completed, mystery race, or has redirection unchecked (preserving normal RacePulsePH signup/events flow).

Run: `npx tsx --test tests/race-registration-redirect.test.ts`
Expected: PASS/FAIL per new assertions (verify green after helper verification).

- [ ] **Step 2: Wire `?register=<raceId>` immediate redirect in `src/App.tsx`**

- Add a `useEffect` keyed on `pendingRaceId` (for both guest and signed-in paths) that checks `getSharedRacesSnapshot().races.find((r) => r.id === pendingRaceId)` first, and if not yet cached, reads `getDoc(doc(db, 'races', pendingRaceId))` (guarded against unmount/raceId changes with a `cancelled` flag).
- When `resolveDeepLinkRegistrationRedirect(race)` returns a safe URL, immediately invoke `window.location.replace(redirectUrl)` (without forcing signup or navigating into the 4-step runner form).
- Keep guest landing -> `PublicRaceLanding` `onRegister` working unchanged for non-redirected races.

- [ ] **Step 3: Wire Register CTAs across Public & Runner components**

- `src/components/PublicRaceLanding.tsx`: on Featured race CTA, Race card Register button, and Lightbox Register button, check `const redirectUrl = getRaceRegistrationRedirectUrl(race, today)`. When truthy, call `openExternalRegistrationUrl(redirectUrl)`, render `ExternalLink` icon, and include `<span className="sr-only"> (opens external registration in a new tab)</span>`.
- `src/components/PublicRaceResults.tsx`: check `getRaceRegistrationRedirectUrl(race)`. When truthy, clicking the Register button calls `openExternalRegistrationUrl(redirectUrl)` and displays `ExternalLink` icon + accessible new-tab cue.
- `src/components/runner/RunnerHomePanel.tsx`: in `openRaceRegistration(raceId)` look up the race in `races`; if `getRaceRegistrationRedirectUrl(race, todayStr)` is truthy, call `openExternalRegistrationUrl(redirectUrl)` directly instead of navigating to Explore; update Featured, Grid, and Schedule Register buttons to render `ExternalLink` icon when redirected.
- `src/components/RunnerDashboard.tsx`: in `onRegisterRace` handler, check `visibleRaces.find((r) => r.id === raceId)` and call `openExternalRegistrationUrl(redirectUrl)` if active.
- `src/components/runner/RunnerExplorePanel.tsx`: in `handleCatalogRegister(raceId)`, check `races.find((r) => r.id === raceId)` and call `openExternalRegistrationUrl(redirectUrl)` if active.
- `src/components/runner/RunnerAllRacesPanel.tsx`: on both the compact bottom-sheet Register button and the desktop header Register button, check `getRaceRegistrationRedirectUrl(race)`; if truthy, call `openExternalRegistrationUrl(redirectUrl)` and show `ExternalLink` icon with the `"Register"` label.
- `src/components/runner/RunnerEventsPanel.tsx`:
  - Helper `handleStartRegistration(race: Race)`: if `const redirectUrl = getRaceRegistrationRedirectUrl(race)` is truthy, call `openExternalRegistrationUrl(redirectUrl)` and return; otherwise select race and `setShowForm(true)`.
  - Wire `handleStartRegistration` into the mobile card Register button, desktop card Register button, compact `OpenEventCanvasView` `onStartForm`, and desktop inspector dock primary CTA (showing `ExternalLink` icon and `Register on External Site` / `External Registration` cue when redirected).
  - In the `requestedRaceId` `useEffect`: if `requestedRaceAction === 'register'` and `getRaceRegistrationRedirectUrl(matchedRace)` is truthy, do NOT set `showForm(true)`; open the external URL and keep details visible.
  - Inside the `showForm && selectedRace` branch: if `getRaceRegistrationRedirectUrl(selectedRace)` becomes truthy while viewing, render a clean external-registration handoff card with an **Open External Registration** link and **Back to Event Details** button instead of the 4-step form.

- [ ] **Step 4: Type-check, lint, and run unit tests**

Run: `npm run lint && npm run lint:code && npx tsx --test tests/race-registration-redirect.test.ts`
Expected: PASS (exit code 0).

- [ ] **Step 5: Commit**

```bash
git add src/App.tsx src/components/PublicRaceLanding.tsx src/components/PublicRaceResults.tsx src/components/RunnerDashboard.tsx src/components/runner/RunnerHomePanel.tsx src/components/runner/RunnerAllRacesPanel.tsx src/components/runner/RunnerExplorePanel.tsx src/components/runner/RunnerEventsPanel.tsx tests/race-registration-redirect.test.ts
git commit -m "feat(registration): route Register CTAs and deep links to external redirect URL"
```

---

### Task 5: Full Verification Suite & Playwright Visual Delivery Gate

**Files:**
- Verify only (no production code changes unless a gate uncovers a defect).

- [ ] **Step 1: Run full automated checks**

Run:
```bash
npm run lint
npm run lint:code
npm run lint:functions
npm run functions:parity
npm run verify:rbac
npm test
npm run security:check
npm run build
```
Expected: All commands exit with code `0` and 0 failures.

- [ ] **Step 2: Run headless Playwright UI verification (Light + Dark, Desktop 1440x900 + Mobile 390x844)**

Start local dev/preview server or Playwright fixture harness, verify:
- Race Setup form with **Use external registration link** unchecked vs checked (input visible, URL validation error on invalid URL, payment bypass notice visible, Event Registration QR dialog showing redirect destination).
- Public / Runner race card Register CTA showing external-link cue and invoking `window.open` with `(url, '_blank', 'noopener,noreferrer')`.
- Capture screenshots in light and dark modes across `1440x900` and `390x844`, inspect every screenshot via `read_file`, assert `scrollWidth <= innerWidth`, and assert zero console/page errors.

- [ ] **Step 3: Report verification evidence & 1-line Purpose Log**

Present fresh command exit codes, inspected screenshot findings, click-through log, and 5-axis engineering review verdict.
