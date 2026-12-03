# Skill Orchestration Directory

Full reference for RacePulsePH skill routing, execution pipelines, conflict precedence, and regression feedback. Loaded on demand when planning multi-step changes; keep [AGENTS.md](../../AGENTS.md) minimal for normal edits.

## 0. Canonical 8-Category Taxonomy & Research Basis

Per *SPEM* (`arXiv:2610.26995`, Oct 2026) and *Compositional Skill Routing* (`arXiv:2606.18051`, Jun 2026), all 45 workspace skills in `.agents/skills/skills-library.json` are organized into 8 non-overlapping categories with an enforced acyclic dependency graph (`dependsOn` DAG) and deterministic verifiers (*SkillsBench*, `arXiv:2602.12670`, Feb 2026):

| Category ID | Primary Focus | Latest Research & Technique Anchors | Max Concurrent |
| :--- | :--- | :--- | :-: |
| `quality-governance` | Anti-slop filter, copy/code hygiene, skill & agent makers | Progressive disclosure (`arXiv:2602.12430`), SkillsBench verifiers, MACLA contrastive refinement (`arXiv:2512.18950`) | 2 |
| `ui-ux-accessibility` | UI design, WCAG 2.2, ISO layouts, feedback, motion, all-screen audit | WCAG 2.2 SC 2.5.8 target sizing, Fitts's Law thumb-zone coupling, INP < 200ms, Playwright visual gates | 2 |
| `mobile-native-gnss` | Capacitor Android, edge-to-edge insets, GNSS filtering | Speed-adaptive Kalman + Barron M-estimator outlier rejection, FGO & 3DMA/TDCP course snapping (2025) | 2 |
| `gis-cartography` | MapLibre GL JS v6, PMTiles, terrain, sprites, glyphs, Native parity | MapLibre v6 `setMissingStyleImageResolver`, `{ diff: false }`, type-guarded style filters | 1 |
| `security-access` | Zero-Trust RBAC, rules validation, AppSec deep, pre-launch audit | Formal Policy-as-Code negative verification (2024-2025), OWASP API Top 10 & LLMSVS boundaries | 2 |
| `data-resilience-realtime` | Firestore transactions, idempotency, race-day DR, live sync | Local-first deterministic sync (Ink & Switch), monotonic BigInt ticks, decorrelated exponential jitter | 2 |
| `performance-observability` | Vite bundles, CDN headers, Functions latency, telemetry | Route-scoped CSS/JS splitting, partitioned CDN Cache-Control, OpenTelemetry conventions & tail sampling | 2 |
| `launch-release-cicd` | SEO, legal trust, launch UX, release engineering, CI/CD, Play Store | Mutation-guided & PBT testing (`arXiv:2506.02954`, `Ephyra`), SLSA checksums, SemVer & hook parity | 2 |

## 1. Skill Inventory & Phase Mapping

Every installed workspace skill is mapped to one lifecycle phase with a trigger condition:

### Phase 1: Plan & Clarify
- `modern-web-guidance`: Trigger before writing web UI, CSS layouts, or client-side JS to check current Web Platform standards and modern primitives.
- `racepulse-realtime-delivery`: Trigger when designing live data feeds to choose between Firestore onSnapshot, LAN HTTP polling, or RFID bridge polling.
- `maplibre-tile-sources`: Trigger during map architecture planning to choose between GeoJSON, vector tiles, or raster tiles based on dataset thresholds.
- `maplibre-native-gl-js-parity`: Trigger before planning cross-platform map features to catch behavioral gaps between MapLibre Native and GL JS.

### Phase 2: Implement & Design
- **Core Quality & Copy**:
  - `antislop`: Trigger as the base design-engineering quality filter during all code generation.
  - `antislop-ui`: Trigger when constructing visual interfaces, color palettes, spacing rhythm, and components.
  - `antislop-layoutmobile`: Trigger when building fluid responsive grid and tap-target reflow from phone to desktop.
  - `antislop-copywriting`: Trigger when writing or revising microcopy, headlines, form labels, or error text.
- **RacePulse Domain UI & Native**:
  - `racepulse-runner-mobile-ui`: Trigger when building or refactoring runner screens, bottom sheets, live queues, or foldable split views.
  - `racepulse-gps-precision`: Trigger when calibrating GNSS accuracy, Kalman filter parameters, Capacitor geolocation, or course corridor map-matching.
  - `racepulse-responsive-ui`: Trigger when building operational or administrative screens for race day across desktop, tablet, and phone.
  - `android-layout-specialist`: Trigger when implementing Jetpack Compose, XML ConstraintLayout, or Capacitor Android WindowInsets (edge-to-edge).
  - `capacitor-android-architect`: Trigger when packaging web routes into Capacitor Android wrappers, native bridge plugins, or AAB builds.
  - `motion-transition-architect`: Trigger when adding 60/120fps route transitions, shared-element morphs, or skeleton shimmer loaders.
  - `racepulse-feedback`: Trigger when adding toast notifications, action confirmations, or unsaved-change dialogs.
- **RacePulse Backend, Data & Resilience**:
  - `racepulse-data-integrity`: Trigger when writing Firestore transactions, bib number serialization, composite indexes, or dual-sync merges.
  - `racepulse-access`: Trigger when implementing role presets, individual overrides, race scopes, and server-side authorization checks.
  - `racepulse-resilience-patterns`: Trigger when writing Cloud Functions, PayMongo webhooks, retry queues, or network backpressure.
- **Map Implementation**:
  - `maplibre-cartography`: Trigger when styling map layers, labels, and marker figure-ground readability over aerial imagery.
  - `maplibre-sprites-icons`: Trigger when adding runtime map icons, SVG markers, spritesheets, or route shields.
  - `maplibre-terrain-rendering`: Trigger when rendering 3D elevation, hillshade raster-dem sources, or contour lines.
  - `maplibre-fonts-glyphs`: Trigger when setting up custom glyph servers, font PBFs, or non-Latin script rendering.
  - `maplibre-pmtiles-patterns`: Trigger when integrating serverless single-file PMTiles via HTTP range requests.
  - `maplibre-mapbox-migration`: Trigger when replacing legacy Mapbox GL JS APIs and mapbox:// URLs with MapLibre equivalents.

### Phase 3: Debug & Fix
- `racepulse-observability`: Trigger when investigating LAN/bridge liveness drops, logging health, or error rate spikes.
- `racepulse-reliability-dr`: Trigger during network partitions, local JSON sync recovery, or BigInt tick skew debugging.
- `maplibre-source-wiring`: Trigger when a map layer fails to render, tile sources fail, or setFeatureState does not update.
- `maplibre-v6-migration`: Trigger when debugging ESM bundler breakage or event signature changes after a MapLibre v6 upgrade.

### Phase 4: Test & Verify
- `antislop-human`: Trigger to run automated contrast checks (WCAG AA), keyboard navigation audits, and focus-ring verification.
- `iso-ui-layout-auditor`: Trigger to audit rendered desktop (100vh) or mobile (100dvh) layouts against ISO ergonomic density rules.
- `racepulse-all-screen-audit`: Trigger for exhaustive app-wide UI reviews covering every reachable screen, role, state, viewport, and theme with manifest verification.
- `racepulse-launch-ux-states`: Trigger to verify above-the-fold CTA placement, loading skeletons, error states, and submission confirmations.
- `racepulse-launch-seo`: Trigger to audit Open Graph cards, route metadata, sitemaps, robots.txt, and image alt attributes.

### Phase 5: Review & Harden
- `antislop-code`: Trigger during pre-commit cleanup to strip boilerplate comments while preserving code logic.
- `racepulse-security-prelaunch`: Trigger as the mandatory 20-point security audit across secrets, rules, auth, and uploads before deployment.
- `racepulse-appsec-deep`: Trigger when auditing Cloud Functions CORS allowlists, token revocation, SSRF risks, and input sanitization.
- `racepulse-access-validation`: Trigger before deploying updated Firestore security rules or permission matrices.
- `racepulse-delivery-performance`: Trigger to audit Vite asset bundles, CDN headers, Cloud Function cold starts, and Firestore read costs.
- `racepulse-launch-trust-legal`: Trigger to audit privacy policies, terms of use, local storage disclosures, and live support contacts.
- `racepulse-release-engineering`: Trigger when validating build pipelines, generated rules, feature rollout flags, and lockfiles.

### Phase 6: Docs & Utility
- `racepulse-hit-it`: Trigger exclusively when the user chats "hit it" to commit, merge, push, tag GitHub release, and build Play Store AAB.
- `racepulse-github-release-cicd`: Trigger when configuring automated semantic versioning, git hooks, or GitHub Actions workflows.
- `racepulse-skill-maker`: Trigger when authoring or updating workspace skills in `.agents/skills/`.
- `racepulse-agent-maker`: Trigger when creating or updating custom workspace specialist agent definitions.
- `maplibre-skill-authoring`: Trigger when distilling novel MapLibre debugging workflows into documented runbooks.

## 2. Default Execution Pipelines

### Pipeline A: New Feature or Major Change
1. **Plan & Clarify (Phase 1)**: `modern-web-guidance` (UI) or `racepulse-realtime-delivery` (data/timing).
2. **Implement & Design (Phase 2)**: Core domain skill (`racepulse-data-integrity`, `racepulse-runner-mobile-ui`) paired with `antislop`.
3. **Test & Verify (Phase 4)**: `racepulse-launch-ux-states` and `antislop-human`.
4. **Review & Harden (Phase 5)**: `racepulse-security-prelaunch` and `antislop-code`.

### Pipeline B: Bug Fix
1. **Debug & Fix (Phase 3)**: `racepulse-observability` or `racepulse-reliability-dr`.
2. **Implement & Design (Phase 2)**: Targeted domain skill (`racepulse-data-integrity`, `maplibre-source-wiring`).
3. **Test & Verify (Phase 4)**: `racepulse-launch-ux-states`.
4. **Review & Harden (Phase 5)**: `antislop-code`.

### Pipeline C: UI or UX Change
1. **Plan & Clarify (Phase 1)**: `modern-web-guidance`.
2. **Implement & Design (Phase 2)**: `racepulse-runner-mobile-ui` or `racepulse-responsive-ui` + `antislop-ui`.
3. **Test & Verify (Phase 4)**: `iso-ui-layout-auditor` + `antislop-human`.
4. **Review & Harden (Phase 5)**: `antislop-code`.

### Pipeline D: Quick or Trivial Edit (Explicit Bypass)
- **Scope**: Minor copy updates, CSS spacing/color tweaks, typo fixes, or single-variable adjustments.
- **Rule**: Skip Phases 1, 3, 4, and 5 to avoid verification bloat. If editing text, use only `antislop-copywriting`; otherwise execute directly with zero skills loaded.

## 3. Conflict Resolution & Priority Rules

- **UI & Layout Precedence**: Runner screens, queues, and bottom sheets use `racepulse-runner-mobile-ui`; operational consoles use `racepulse-responsive-ui`; native Android WindowInsets use `android-layout-specialist`. Do not load `antislop-layoutmobile` alongside domain layout skills.
- **Security Precedence**: `racepulse-security-prelaunch` is the top-level pre-deploy gate. Use `racepulse-appsec-deep` only for Functions CORS/token/SSRF changes, and `racepulse-access-validation` only for Firestore/Storage rules or permission matrix changes. Never load all three together.
- **MapLibre Precedence**: Load at most one MapLibre skill per turn (`maplibre-source-wiring`, `maplibre-cartography`, `maplibre-tile-sources`, or the exact sub-topic skill).
- **Phase Concurrency Limit**: Load at most 2 active skills per phase; drop generic filters when domain-specific skills apply.

## 4. Guardrails & SkillTriage Habit

1. **Progressive Disclosure**: Read a skill's `SKILL.md` only when triggered, and load `references/*.md` only on demand.
2. **Non-Binding Example Rule**: Treat template parameters, URLs, and sample snippets inside skills as illustrative only, never overriding task inputs or defaults.
3. **Explicit Activation**: Announce `Using skill: <name>` before applying a skill workflow.
4. **SkillTriage Post-Mortem Habit**: After resolving a production bug or regression, note whether the loaded skill caught or missed the root cause and encode repeatable invariants as executable scripts and tests (`scripts/` + `tests/`).
