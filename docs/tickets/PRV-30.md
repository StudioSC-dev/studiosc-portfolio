PRV-30
# Reference variants for every expiry stage of the later rows

**Planned:** model chosen by the orchestrator (no routing row), M, wave 2 fix (blocks PRV-10's and PRV-19's fidelity checks)

- **Goal:** the PRV-27 diff audit (sol#2) found that the committed `docs/boards/spec.json` holds reference variants only for the combination of pending `later` rows at PRV-22 time. When a row expires, the fidelity check asks for the variant without it, and that variant does not exist. For example, once PRV-10 merges and D9 expires while D5 (expires PRV-19) is still pending, the phone `chrome/header` check requests `light/default+pre-D5` and `dark/default+pre-D5`, and both are missing. The desktop lookup also requests a variant that is missing whether or not PRV-6 and PRV-7 have merged. Tickets such as PRV-10 cannot regenerate references themselves, since their scope excludes `docs/boards/`. Generate every variant the check can request at any supported merge order of the expiring tickets, and prove that each one resolves.
- **Depends on:** PRV-22, PRV-29, PRV-27, PRV-28 (all edit the register, the references or the regeneration path; this ticket starts from main after they merge).
- **Scope:**
  - `scripts/boards/`: only the planner or regen change needed to enumerate and render the expiry-stage variants. The comparison, the tolerances and the row definitions stay as they are.
  - `docs/boards/spec.json` and `docs/boards/ref/`: the added variants, regenerated with `npm run boards:regen` and the pinned canvas runtime, never edited by hand. Existing variants keep their bytes and entries. `docs/boards/manifest.json`, `deviations.md` and `sections.json` equal the PR base.
  - `e2e/fidelity-harness.spec.ts`: the scenarios below.
  - `docs/tickets/PRV-30.md`: this ticket.
  - No site code.
- **Running the scenarios:** run AC3 locally at the PR head with the pinned canvas runtime and record the results for the work audit. AC1, AC2 and AC4 run in CI with committed references. Record the passing CI `test` job at the PR head in the work audit report.
- **AC:**
  1. For every subset of the expiring tickets named in the `later` rows' `expires` cells (every possible set of merged tickets), and for every row, state, width and theme the check would compare, the production planner's requested reference key exists in the committed `spec.json` with its reference files present. The scenario enumerates the subsets from the register, not from a hard-coded list. T: `fidelity-harness.spec.ts › every expiry stage resolves its reference`.
  2. Each added variant hides exactly the still-pending rows' elements. For `chrome/header` with D9 expired and D5 pending, the reference shows the Seth and Christine list items and omits the CV links. With D5 expired as well, it shows both. T: `fidelity-harness.spec.ts › expiry-stage variants hide only pending rows`.
  3. With the pinned runtime, rerunning regeneration for the affected boards from the PR head leaves `docs/boards/spec.json` byte-identical to the PR head and reproduces the complete set of paths and file bytes under `docs/boards/ref/`. Every pre-existing variant's entries and reference files also equal the PR base. T: `fidelity-harness.spec.ts › regenerates the affected board references exactly` (extended).
  4. Using the base and head of the PR that implements PRV-30, `git diff --name-only --no-renames <base>...<head>` lists only `scripts/boards/check.ts`, `scripts/boards/capture.ts`, `scripts/boards/inpage.js`, `scripts/boards/regen.ts`, `docs/boards/spec.json`, paths under `docs/boards/ref/`, `e2e/fidelity-harness.spec.ts`, and `docs/tickets/PRV-30.md`. The existing scope restriction still limits edits in those harness files to expiry-stage planning and regeneration. The scenario verifies that the manifest, `deviations.md`, `sections.json`, the tolerances and every pre-existing `spec.json` entry and reference file equal the PR base. The scenario also verifies that `scripts/boards/compare.ts` is byte-identical to the PR base. T: `fidelity-harness.spec.ts › PRV-30 changes only scoped paths`.

## Known gaps

- The ticket audit stopped after 2 rounds, per the portfolio ticket-audit cap (owner, 2026-11-24). Round 2's single warning (AC4 names the permitted harness files) is applied in this final fix pass and not re-audited.

## Amendment (2026-11-27, owner ruling on PRV-29: "Keep refs, double-check regens")

- **Why:** PRV-29 keeps the committed references byte-identical, but it leaves a known race. Under host load, the opener's `tab-sites` capture on `range-dark-desktop` and `range-light-desktop` can be filed a frame late (PRV-29 Known gaps).
- **Change:** before committing any reference or `spec.json` change, the writer runs the regeneration for the affected boards twice, independently, from a clean output tree, with nothing else running on the suite lock. The two outputs' `spec.json` and every file under `ref/` must be byte-identical. If they are not, the writer reruns, and must not commit either output until two consecutive runs agree. The PR records both runs' `spec.json` SHA-256 and the run logs.
- **AC3 adjusted:** besides the rerun from the PR head, every pre-existing opener `tab-sites` capture (both desktop boards, every theme and reduced-motion variant) keeps its PR-base path and digest. T: `fidelity-harness.spec.ts › regenerates the affected board references exactly` (extended).
- **Known gaps:** this amendment was added after the ticket audit, under the owner's PRV-29 ruling, and was not ticket-audited; the diff audit covers it.
