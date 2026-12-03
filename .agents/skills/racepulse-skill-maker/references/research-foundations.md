# Research Foundations for Agent Skills and Procedural Memory

RacePulsePH skill engineering follows empirical findings from 2024 to 2026 peer-reviewed and arXiv research on procedural memory, skill composition, and deterministic verification.

## Core Papers and Engineering Translations

1. **Agent Skills for Large Language Models: Architecture, Acquisition, Security, and the Path Forward** (`arXiv:2602.12430`, Feb 2026)
   - *Finding:* Modular `SKILL.md` packaging with progressive context disclosure reduces prompt bloat while enforcing clear capability and security boundaries.
   - *RacePulsePH implementation:* Enforce a strict 120-line cap on `SKILL.md`, lazy-load deep guides in `references/*.md`, and constrain `allowed-tools` on script-running skills.

2. **SkillsBench: Benchmarking How Well Agent Skills Work Across Diverse Tasks** (Li et al., `arXiv:2602.12670`, Feb 2026)
   - *Finding:* Across 87 standardized tasks, human-curated domain skills paired with deterministic verifiers substantially boost task pass rates, whereas generic self-generated skill boilerplate degrades performance.
   - *RacePulsePH implementation:* Every repo skill must include concrete repo paths, explicit Guardrails/Gotchas (`BG`), and runnable deterministic verification steps (`NVS`), enforced by `validate-skill-library.cjs --strict`.

3. **SPEM: Structure-Aware Procedural Memory for Efficient Skill Use in LLM Agents** (`arXiv:2610.26995`, Oct 2026)
   - *Finding:* Flat semantic retrieval over large skill lists degrades precision and increases token waste. Splitting memory into atomic skills and a structured Skill-DAG improves selection and composition.
   - *RacePulsePH implementation:* Partition all skills into 8 canonical `categories[]` in `.agents/skills/skills-library.json` and enforce an acyclic `dependsOn` Skill-DAG check in `validate-skill-library.cjs`.

4. **Compositional Skill Routing for LLM Agents: Decompose, Retrieve, and Compose** (`arXiv:2606.18051`, Jun 2026) and **Agent Workflow Memory (AWM)** (Wang et al., `arXiv:2409.07429`, Sep 2024)
   - *Finding:* Decomposing complex tasks into sub-workflows and composing dependency-ordered skills outperforms monolithic prompt loading.
   - *RacePulsePH implementation:* `.agents/rules/skill-orchestration.md` routes tasks through bounded phase pipelines (max 2 concurrent skills per phase, 1 MapLibre skill per turn).

5. **MACLA: Learning Hierarchical Procedural Memory for LLM Agents through Bayesian Selection and Contrastive Refinement** (`arXiv:2512.18950`, Dec 2025) and **Memp: Exploring Agent Procedural Memory** (`arXiv:2508.06433`, Aug 2025)
   - *Finding:* Procedural memory stays reliable only when agents refine rules from failure-vs-success contrasts and deprecate obsolete instructions.
   - *RacePulsePH implementation:* `SkillTriage` post-mortems promote recurring bug patterns into executable scripts and regression tests in `scripts/` and `tests/`, rather than appending unbounded prose.
