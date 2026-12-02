# AGENTS.md: Workspace Rules & Directives

## 1. Proof-First Engineering & Frontend Standards

Apply discipline and objective checks rather than template output. Visual identity comes from `DESIGN.md` or `.impeccable.md`. Detailed design foundations live in [frontend.md](.agents/rules/frontend.md). For app-wide UI reviews or requests to check every screen, read [racepulse-all-screen-audit](skills/racepulse-all-screen-audit/SKILL.md) and enforce its full inventory and viewport/theme/state evidence gate.

- **Criteria (`C-1` to `C-5`)**: 1-line functional reason per visual/structural decision; zero dead controls; content-driven layout; resilient across viewports, themes, error states, and keyboard navigation; claims and metrics grounded in verified repo data.
- **Visual Foundations**: Cap to 4 font sizes (`H1`, `H2`, body, caption) and 2 weights (`semibold`, `regular`). Spacing strictly multiples of 4px/8px. Define colors in OKLCH with 60/30/10 canvas/structure/accent split and WCAG AA contrast. Animate GPU properties (`transform`, `opacity`) under 300ms and honor `prefers-reduced-motion`.
- **Hard Prohibitions**:
  - No em dash (`U+2014`) in UI copy or skill text; use commas, periods, colons, or parentheses.
  - No fabricated metrics ("10K+ Users", "+/-0.001s"), fake testimonials, AI avatars, or unverified security claims.
  - No dead links, placeholder buttons, or eyebrow capsule pills parked above headlines.
  - No external string-patching scripts for UI changes, and no generic SaaS card/logo/terminal templates.
- **Copy Audit**: Strip AI tropes/adverbs and rewrite passively phrased statements into active technical verbs matching natural Philippine running community voice ("Happy running ka Racepulse!").
- **Mandatory UI Delivery Gate (PASS/FAIL)**: After final UI edits, verify via headless Playwright screenshots in light and dark modes across desktop (`1440x900`/`1280x800`) and mobile (`390x844`), inspect every image with `read_file`, log click-through interactions, verify `scrollWidth <= innerWidth` and zero console errors, report guard exit codes (`0`), and provide a 1-line Purpose Log.

---

## 2. Core Workflow & Verification Commands

Inspect impacted modules before running broad suites so inner-loop edits stay fast without skipping merge gates:

- Type check: `npm run lint` (`tsc --noEmit`)
- AST impact lookup: `npm run test:map -- --file <repo_path>`
- Fast affected tests: `npm run test:affected` (auto-flags `npm run verify:rbac` for rules/policy/server edits)
- Full test suite: `npm test`
- Production build: `npm run build`
- Security scan: `npm run security:check`
- Strict skill & agent lint: `npm run skills:check`

---

## 3. Compact Skill Orchestration Rules

Full 6-phase routing catalog, Pipelines A-D, and overlap conflict tables live in [skill-orchestration.md](.agents/rules/skill-orchestration.md). Always enforce these top-level guardrails:

1. **Progressive Disclosure**: Never load all `SKILL.md` files upfront; read a skill only when triggered, and lazy-load `references/*.md`.
2. **Concurrency Limit**: Load at most 2 active skills per phase (and at most 1 MapLibre skill per turn).
3. **Pipeline D Quick-Edit Bypass**: For minor copy edits, simple CSS tweaks, or single-variable fixes, skip heavy multi-phase stacks (`antislop-copywriting` only for text, zero skills otherwise).
4. **Non-Binding Examples**: Treat snippets and defaults inside skills as templates; replace with task-specific inputs and verify paths exist on disk.
5. **Explicit Activation & Verification**: Announce `Using skill: <name>` when applying a skill, and close tasks using only fresh verification exit codes (`antislop-human`, `iso-ui-layout-auditor`, `racepulse-security-prelaunch`, or CLI/test gates).
