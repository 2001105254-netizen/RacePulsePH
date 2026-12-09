# Race Configuration Registration Redirection Design

Date: 2026-12-09
Status: Approved (Approach A)
Size: Small-to-medium feature

## Intent & Goals

Allow admins and race organizers to configure an optional external registration redirection link per race inside **Race Setup**. When the redirection checkbox is checked and registration is open, clicking **Register** anywhere on RacePulsePH (or scanning/opening `?register=<raceId>`) sends the runner to the configured external URL instead of RacePulsePH's built-in registration and payment flow. When unchecked, RacePulsePH uses its standard built-in registration flow while preserving the saved URL for later toggling.

### Goals
- Toggleable redirection (`registrationRedirectEnabled`) + saved URL (`registrationRedirectUrl`) on `Race`, editable in **Race Setup** under **Registration status**.
- Consistent external redirect behavior across public landing, race details/results, signed-in runner views, Registration QR, and `?register=<raceId>` deep links.
- Non-destructive toggling: unchecking redirection retains `registrationRedirectUrl`; enabling redirection bypasses in-app registration and payments without wiping saved payment settings.
- Server-side enforcement in Firestore security rules and `paymentsApi` so redirected races cannot accept bypassed in-app registrations, coupons, or PayMongo/manual payments.

### Non-Goals & Anti-Goals
- No post-registration thank-you redirects or custom URL shortener analytics in this change.
- Anti-goal: never accept unsafe URL schemes (`javascript:`, `data:`, `file:`) in either client rendering or Firestore rules.
- Anti-goal: never allow a race with redirection enabled to silently accept in-app Firestore registrations or PayMongo charges via stale tabs or direct API calls.

## Approaches Considered

1. **Approach A (Selected): Dedicated toggle + URL fields, shared redirect helper, and full client + server enforcement.** Stores `registrationRedirectEnabled` and `registrationRedirectUrl` on `Race`, resolves all UI Register CTAs through one shared helper, keeps QR codes pointed at `https://racepulseph.com/?register=<raceId>` (auto-redirecting without forced signup so printed QR posters survive URL edits), and enforces the redirect lock in Firestore rules and `payments-service.js`. Trade-off: touches rules and Cloud Functions in addition to UI, requiring coordinated deployment.
2. **Approach B (Rejected): Client-only UI redirect + external URL hardcoded in QR.** Smaller diff, but leaves direct Firestore/Payments API bypasses open and breaks printed QR posters whenever the organizer edits the URL or switches back to built-in registration.
3. **Approach C (Rejected): Single nullable `registrationRedirectUrl` field without a boolean flag.** One fewer field in rules, but unchecking redirection wipes the organizer's link on save instead of preserving it.

## 1. Requirements

### Functional Flows
- **Race Setup (`src/components/RaceSetupPanel.tsx`)**:
  - Inside the **Registration status** panel, add a checkbox **Use external registration link** (`registrationRedirectEnabled`) and a conditional URL input **Redirection link** (`registrationRedirectUrl`, type `url`, placeholder `https://...`), gated by `race.registration` on edit and `race.create` on new races.
  - Persist both fields in `RaceSetupDraftData` (`useFormDraft`), form reset, edit load, and incremental `updateDoc` patch logic.
  - Client validation on save: if `registrationRedirectEnabled` is checked, `registrationRedirectUrl` must be a valid `http://` or `https://` URL (max 2048 chars, via `safeExternalUrl`); if unchecked and non-empty, still reject invalid URL syntax so bad links are never stored.
  - While `registrationRedirectEnabled` is checked, show an inline notice in the payment card that in-app Online Payment and Manual Payment are bypassed while redirection is active (without wiping existing saved payment configuration or requiring `payment.configure` permission just to toggle redirection).
  - In the **Event registration QR** dialog, keep the QR code URL as `https://racepulseph.com/?register=<raceId>` and display an informational note showing the active external redirect destination when redirection is enabled.
- **Shared Redirect Helper (`src/lib/raceRegistration.ts`)**:
  - `getRaceRegistrationRedirectUrl(race: Race, today?: string): string | undefined`: returns normalized `safeExternalUrl(race.registrationRedirectUrl)` only when `isRaceRegistrationOpen(race, today)` is `true` and `race.registrationRedirectEnabled === true`; otherwise `undefined`.
  - `openExternalRegistrationUrl(url: string): boolean`: validates with `safeExternalUrl` and opens in a new tab via `window.open(safeUrl, '_blank', 'noopener,noreferrer')`, falling back to `window.location.assign(safeUrl)` only if popups are blocked (`null` return) so mobile WebViews/Capacitor never dead-end.
- **Public & Runner Registration Surfaces**:
  - `PublicRaceLanding.tsx` (featured race CTA, race cards, lightbox modal; hero generic Register CTA remains signup unless bound to a specific redirected race), `PublicRaceResults.tsx`, `RunnerAllRacesPanel.tsx`, `RunnerEventsPanel.tsx`, `RunnerHomePanel.tsx`, and `RunnerDashboard.tsx`:
    - When `getRaceRegistrationRedirectUrl(race)` returns a URL, clicking **Register** opens the external URL directly (no forced RacePulsePH signup/login or 4-step form) and displays an external-link icon cue plus accessible screen-reader context `(opens external registration in a new tab)`.
    - If a runner selects a redirected race inside `RunnerEventsPanel` (e.g., detail panel or bottom sheet), clicking Register opens the external link instead of mounting the 4-step registration form; if the form state is somehow targeted for a redirected race, render an external-registration handoff panel with the link instead of the form.
- **Deep Link Redirect (`src/App.tsx`)**:
  - When a visitor lands on `/?register=<raceId>` (guest or signed-in) and the loaded race has an active `getRaceRegistrationRedirectUrl(race)`, redirect directly to that URL via `window.location.replace(redirectUrl)` instead of forcing the RacePulsePH signup screen or runner registration wizard. If the race is closed, a mystery race, missing, or has redirection unchecked, preserve the existing RacePulsePH flow unchanged.

### Non-Functional SLOs
- Redirect resolution latency: < 50ms client-side once shared `races` snapshot is warm; < 500ms p95 on cold `?register=<raceId>` deep-link direct `getDoc`.
- Availability & durability: Backed by existing Firestore `races/{raceId}` document; zero new external runtime dependencies.
- Accessibility & visual compliance: Maintain WCAG AA contrast, 44px minimum touch targets, semantic labels/descriptions, keyboard focusability, zero em dashes, and desktop/mobile responsive parity in light and dark themes.

## 2. Load Estimate
- Reuses existing `races` collection reads (`subscribeSharedRaces`) and single-doc read on cold `?register=<raceId>` landing:
  - **Average RPS**: ~0.5 RPS steady-state (no net new read queries for browsing users).
  - **Peak RPS**: ~20 to 50 RPS during race launch / QR poster scan spikes (single cached Firestore doc read per cold `?register=<raceId>` hit).
  - **Storage growth**: <= 2.1 KB max per race document (`boolean` + URL string <= 2048 chars); < 1 MB/year across hundreds of races.
  - **Bandwidth**: <= 2 KB added per race payload in `races` snapshot (< 100 KB/s at peak).

## 3. Simplest Viable Architecture (Monolith-First)
- Extend the existing `Race` document in Firestore, the existing `src/lib/raceRegistration.ts` module, the existing `scripts/build-access-rules.cjs` / `scripts/firestore-base.rules` generator, and the existing `paymentsApi` Cloud Function (`functions/payments-service.js`).
- Zero new collections, microservices, redirect proxy endpoints, or npm dependencies.
- **Revisit trigger**: If organizers later need server-side click-through analytics, UTM attribution, or HTTP 302 edge redirects without loading the SPA bundle, add a lightweight Firebase Hosting rewrite to a cached redirect function.

## 4. Data, Consistency & Security Boundaries

### Schema (`src/types.ts`)
```ts
registrationRedirectEnabled?: boolean;
registrationRedirectUrl?: string;
```

### Authn vs Authz & Validation
- **Firestore `races/{raceId}` rules (`scripts/build-access-rules.cjs` -> `npm run build:rules` -> `firestore.rules`)**:
  - `create`: allow optional `registrationRedirectEnabled` (`bool`) and `registrationRedirectUrl` (`''` or `isSafeHttpUrl(...)`); if `registrationRedirectEnabled == true`, require `isSafeHttpUrl(request.resource.data.get('registrationRedirectUrl', ''))` and `permission('race.registration')`.
  - `update`: add `'registrationRedirectEnabled'` and `'registrationRedirectUrl'` to `affectedKeys().hasOnly([...])`; gate changes to either field on `permission('race.registration')`; validate boolean type and `isSafeHttpUrl(...)` when non-empty; whenever either field changes and `request.resource.data.get('registrationRedirectEnabled', false) == true`, require `isSafeHttpUrl(request.resource.data.get('registrationRedirectUrl', ''))`.
- **Firestore `runners/{regId}` self-registration rule (`scripts/firestore-base.rules`)**:
  - Add `&& race.get('registrationRedirectEnabled', false) != true` to `selfRegistrationWithRaceAndRole` so direct browser writes cannot bypass external registration.
- **Cloud Functions (`functions/payments-service.js`)**:
  - Reject `POST /coupons/preview`, `POST /checkout`, and `POST /manual-register` with HTTP `400` when `race.registrationRedirectEnabled === true`.
- **Client Open-Redirect & XSS Defense**:
  - Validate every URL through `safeExternalUrl` (strict `https:` or `http:` via `new URL(...)`) before rendering `href` or calling `window.open` / `window.location.replace`.
  - Always use `noopener,noreferrer` when opening a new tab.
  - Never allow arbitrary query-parameter URLs; redirect target is exclusively loaded from the organizer-authored Firestore `races/{raceId}` document.

### Context7 Verification Plan
Before implementation, verify exact Firebase JS SDK v12 (`firebase/firestore` `getDoc`/`deleteField`), React 19 form/effect patterns, and Capacitor Android external link handling (`@capacitor/core`) via Context7 (`resolve-library-id` + `query-docs`) where needed.

## 5. Short ADR
- **Decision**: Implement Approach A (`registrationRedirectEnabled` + `registrationRedirectUrl` on `races/{raceId}`, shared `raceRegistration.ts` helper, `?register=<raceId>` auto-redirect, and rules + `payments-service.js` enforcement).
- **Trade-offs & Rejected Alternatives**: Rejected client-only redirects (Approach B) to uphold server-side trust boundaries against duplicate registrations/charges and to prevent printed QR code rot; rejected single-field storage (Approach C) so toggling redirection off does not erase the organizer's saved URL. Also chose non-destructive payment bypass over mutating `onlinePaymentEnabled`/`manualPaymentEnabled` so collaborators with `race.registration` (without `payment.configure`) can toggle redirection cleanly and toggling back off restores prior payment settings.
- **Revisit Threshold**: Re-evaluate for an edge HTTP 302 function if cold SPA load time before `?register=<raceId>` redirect becomes noticeable at > 100 RPS scan bursts or if organizer click-tracking is requested.

## Left to the Builder
- Exact micro-copy and icon selection (`ExternalLink` from `lucide-react`) following RacePulsePH's visual tokens and no-em-dash rule.
- Unit tests (`raceRegistration` helper, `payments-service` rejection, RBAC/rules check via `npm run verify:rbac`) and Playwright light/dark desktop/mobile visual verification of Race Setup and public/runner registration buttons.
