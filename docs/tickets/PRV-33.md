PRV-33
# Make repeated-click motion and the opener capture deterministic

**Planned:** model chosen by the orchestrator (no routing row), M, wave 2 fix. It blocks PRV-9's and PRV-10's fidelity rows in CI, and PRV-30's waived pinned-runtime replay.

- **Goal:** PRV-29 made most real-board regeneration repeatable, but two captures still depend on timing.
  1. **Repeated-click motion.** When a board state clicks a control again while the previous transform transition is still running, the recorded start direction is a mid-flight sample.
     - Holly's pile (`home/holly` states `holly-3`…`holly-6`) records `enter x+y+` in one theme and `enter x-y+` in the other, for the same print and the same board script.
     - The `/seth` and `/christine` galleries (`seth/photos`, `christine/photos`) vary the same way.
     - The site runs the same transitions, so its fidelity rows fail on these lines (PRV-9 and PRV-10 Known gaps). Those scenarios run in CI, so neither ticket can merge green.
  2. **The opener's `tab-sites` capture** on `range-dark-desktop` and `range-light-desktop` is sometimes filed a frame late, even on a quiet host (PRV-29 and PRV-30 Known gaps). PRV-30 adds 8 of these captures.
- **Depends on:** PRV-30 (it changes the planner and the range references). Start from main after PRV-30 merges.
- **Scope:**
  - `scripts/boards/`: the capture and regeneration path, and the site-side capture the fidelity check uses, so both sides sample motion the same way. Do not change comparison tolerances, row definitions, `deviations.md` or `sections.json`.
  - `e2e/fidelity-harness.spec.ts`: the scenarios below.
  - `docs/boards/spec.json` and `docs/boards/ref/`: only values that were themselves samples of the two unstable captures, regenerated with `npm run boards:regen` and the pinned runtime, never edited by hand. `docs/boards/manifest.json` equals the PR base.
  - `docs/tickets/PRV-33.md`: this ticket.
  - No site code. No change to what a visitor sees or when anything loads.
- **AC:**
  1. **Root causes recorded.** `docs/tickets/PRV-33.md` records the root cause of each instability: the repeated-click start direction, and the late opener frame. Each record cites a deterministic reproduction. It identifies each in-scope capture by board and state, and each affected repeated-click motion row, so AC7 can map every changed reference path and `spec.json` value to a listed capture or sample. T: `fidelity-harness.spec.ts › motion and opener captures do not depend on timing` checks that each record exists and names its reproduction.
  2. **Fixed at head, unstable at base.** For each of the two captures, the scenario applies the same normal condition and the same reproduction condition to the base capture code and the head capture code. It asserts the recorded values differ between the two conditions at the base and are identical at the head. For the motion case it uses one board state that clicks again mid-transition. For `tab-sites` in both desktop themes, the scenario works out the expected frame from the planned capture point and asserts that the head records that frame under both conditions. T: same scenario.
  3. **Same on both sides.** For a repeated click, the board capture and the site capture record the same start direction for the same layout script. A fixture page that runs Holly's pile script is captured both as a board and as a site: the recorded motion lines are equal, in both themes and at 1440 and 390. T: `fidelity-harness.spec.ts › repeated-click motion is recorded the same on boards and site`.
  4. **Regeneration is repeatable.** With the pinned runtime, `boards:regen` run twice for every board in `docs/boards/manifest.json` (once normal, once under induced CPU load) gives identical reference paths, bytes and `spec.json`, and both equal the committed outputs. This is the existing slow test `pinned-runtime regeneration matches committed outputs across host speeds`, and its PRV-30 waiver ends. T: that test.
  5. **Drift is still caught.** The existing "catches each kind of drift" scenario passes. For a repeated-click fixture whose pile really changes direction, the extended scenario asserts that regeneration changes the affected motion-direction line in `spec.json` and that the fidelity check reports that line as drift. T: `fidelity-harness.spec.ts › catches each kind of drift` (extended).
  6. **Downstream rows pass.** On a scratch merge of this head with PRV-9's and PRV-10's branches (with PRV-10's `capture.ts` lazy-image fix), the named scenarios `PRV-9 fidelity rows` and `PRV-10 fidelity rows` both pass against committed references. The writer records the result for the work audit; neither branch is changed by this ticket.
  7. **Scope.** `git diff --name-only --no-renames <base>...<head>` lists only Scope paths. Tolerances, row definitions, `deviations.md`, `sections.json` and `manifest.json` equal the PR base. Every changed `spec.json` value, and every added, removed or modified path under `docs/boards/ref/`, maps to a repeated-click motion sample or an opener `tab-sites` capture identified in AC1. T: `fidelity-harness.spec.ts › PRV-33 changes only scoped paths`.
- **Running the scenarios:** Run AC2 and AC4 locally with the pinned runtime. Run AC6 locally on the scratch merge against committed references. Record their results for the work audit. CI runs with committed references only. Record the CI `test` job result at the PR head in the PR body.

## Known gaps

- The ticket audit stopped after 2 rounds, per the portfolio ticket-audit cap (owner, 2026-11-24). Round 2's one warning (AC1 must list the in-scope captures and motion rows for AC7) is applied in this final fix pass and not re-audited.
