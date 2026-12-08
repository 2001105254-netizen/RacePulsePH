# Per-Distance Fixed Discount Coupons Design

Date: 2026-12-08
Status: Approved (Approach 1, Fixed Peso Discount)

## 1. Requirements

### Functional Flows
- **Race Setup (Admin & Organizer with `payment.configure`)**: Inside each KM distance card in `src/components/RaceSetupPanel.tsx`, provide a per-distance **Discount coupons** button that opens/expands coupon management scoped strictly to that distance.
  - Fields per coupon: `code` (uppercase alphanumeric/`-`/`_`, 3 to 32 chars), fixed peso discount (`discountAmount`, stored in integer `discountCentavos`), optional `maxUses` (positive integer or unlimited), optional `expiresAt` (`YYYY-MM-DD`, Asia/Manila inclusive), and `active` toggle.
- **Runner Payment (`src/components/runner/RunnerEventsPanel.tsx`)**: When registering for a paid distance that has active coupons (`distance.hasCoupons === true`), Step 4 renders a coupon code input and **Apply** action for both **PayMongo online checkout** and **Manual payment**.
  - Applying a valid code updates Step 4, the Cost Summary sidebar, and submit CTAs with original fee, coupon discount, and net total due.
  - A 100%-off fixed coupon (`finalCentavos === 0`) completes registration immediately on the server without PayMongo redirect or manual payment reference.
- **Payment Reconciliation (`src/components/timing/PaymentListPanel.tsx`)**: Displays applied coupon code, discount amount, and original vs payable amount, and lets organizers search by coupon code.

### Non-Functional SLOs
- Coupon preview latency p95: < 400ms (single direct Firestore `doc.get` in `paymentsApi`).
- Consistency: Strong transactional consistency on `maxUses` consumption and bib sequence allocation via Firestore `runTransaction`.
- Security: Coupon codes are never exposed in public `races/{raceId}` reads; discounted totals are always computed and enforced server-side in integer centavos.

## 2. Load Estimate
- Typical Philippine community race registration spike (early-bird launch):
  - **Average RPS**: ~0.2 RPS steady-state across active races.
  - **Peak RPS**: ~15 to 30 RPS during popular event launch windows (coupon preview + checkout burst).
  - **Storage growth**: ~400 bytes per coupon doc (~5 to 20 coupons per race -> < 10 KB/race; negligible at < 5 MB/year).
  - **Bandwidth**: ~500 bytes JSON per preview/checkout request (< 20 KB/s at peak).

## 3. Simplest Viable Architecture (Monolith-First)
- Reuse the existing `paymentsApi` Cloud Function (`functions/payments-service.js`) and Firestore database without adding new services, queues, or external stores.
- Store coupons in `races/{raceId}/coupons/{couponId}` where `couponId = couponDocId(distanceLabel, code)` for O(1) transactional reads without composite indexes.
- Public `races/{raceId}` stores only a boolean `hasCoupons` flag per `RaceDistance`.
- **Revisit trigger**: If a single coupon exceeds > 100 redemptions/second (Firestore 1 write/sec sustained contention limit per document), shard redemption counters across `N` counter subdocs.

## 4. Data, Consistency & Security Boundaries
- **Integer Money**: All coupon discount and total calculations operate in integer centavos (`originalCentavos`, `discountCentavos`, `finalCentavos`), never binary floats.
- **Authn vs Authz**:
  - `races/{raceId}/coupons/{couponId}`: Firestore rules restrict reads/writes to Staff and scoped Organizers with `payment.configure` (`payment.confirm` / `revenue.view` read-only). Client updates cannot mutate `usedCount`.
  - `paymentsApi` verifies Firebase ID Token (`verifyIdToken(..., true)`), App Check, RBAC (`personal.register` / `personal.checkout`), and rate limits per user and IP.
- **Transactions & Idempotency**:
  - `POST /checkout`: Validates coupon, checks `maxUses`, reserves/increments `usedCount` inside the same Firestore transaction as `payments/{paymentId}` and `pendingRegistrations/{uid}_{raceId}`. Reuses fresh pending checkout only when `(distance, entryCategory, couponCode, amount)` match; releases superseded reservation if parameters change; compensates (`usedCount - 1`) if PayMongo API creation fails.
  - `POST /manual-register`: Validates coupon, consumes `usedCount`, increments `bibCounters`, and writes `runners/{uid}_{raceId}` atomically in one transaction with idempotent replay handling.
  - Direct browser Firestore `runners/{regId}` creates continue enforcing full `distance.price` so runners cannot tamper with manual fees from DevTools.

## 5. Short ADR
- **Decision**: Approach 1 (protected `races/{raceId}/coupons/{couponId}` subcollection + `paymentsApi` verification, fixed peso discounts only).
- **Rejected Alternative**: Embedding coupon definitions directly on public `races/{raceId}` distances (Approach 2). Rejected because `races/{raceId}` is world-readable (`allow read: if true`), leaking private VIP/club/sponsor codes in browser DevTools and preventing atomic `maxUses` enforcement on manual registrations.
- **Trade-offs**: Adds 2 routes (`POST /coupons/preview`, `POST /manual-register`) to `paymentsApi`, requiring Cloud Functions deployment alongside frontend and rules.
- **Revisit Trigger**: Re-evaluate if percentage discounts or multi-distance global coupons are requested later.
