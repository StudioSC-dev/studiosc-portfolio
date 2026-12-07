# fidelity harness: gate D19's last-row check to PRV-36's own PR

**Planned:** Sonnet, XS

- **Goal:** `e2e/fidelity-harness.spec.ts › D19 is the owner's signed credit-link row` asserts, through
  `d19PlaceProblems`, that D19 is the last row of `docs/boards/deviations.md`. That holds only in PRV-36's own PR.
  Now that PRV-36 is on main it fails every later PR that appends register rows (PRV-13's PR #57 appends D20-D27 and
  failed with "deviations.md: D19 is not the register's last row"; PRV-11 and PRV-43 will append rows the same way).
  Run that one clause only in PRV-36's own PR, the way PRV-40 and PRV-41 gate theirs.
- **Depends on:** PRV-36 (merged).
- **Scope:**
  - **Files:** may touch only `e2e/fidelity-harness.spec.ts` (`d19PlaceProblems` and its call in the D19 test) and
    `docs/tickets/PRV-44.md`. `docs/boards/deviations.md` and `docs/boards/merged.json` are not touched.
  - `d19PlaceProblems` takes a `last` flag. The D19 test passes `onPrv36(range)` (the PR adds PRV-36's ticket, so
    the base does not hold D19's row). "D19's signed line exists once" and "D19 follows D16" stay unconditional. The
    messages stay as they are.
  - The other use, in `prv36ScopeProblems`, passes `true`: it runs only in `PRV-36 changes only scoped paths`, which
    is already skipped unless `onPrv36(range)`.
  - Scan of `e2e/` for other ungated "this row or entry is last" assertions on the register or `merged.json`:
    `photos.spec.ts` (gated by PRV-41), the `lab.spec.ts` ordering note (inside a test skipped outside PRV-7's own PR),
    the scratch-merge proof in `fidelity-harness.spec.ts` (runs only with `PRV36_SCRATCH_MERGE` and a PRV-36 range),
    and the `merged.json` "gains only PRV-n" checks in `cv`, `people`, `profiles` and `range` (relative to the PR
    base, inside own-PR-gated tests). None is ungated, so no other assertion is changed.
- **AC:**
  1. In a later PR (base holds D19's row) whose head appends rows after D19, `D19 is the owner's signed
     credit-link row` no longer fails on the last row. T: manual, `fidelity-harness.spec.ts -g "D19 is the owner's
     signed"` with `PR_BASE_SHA`/`PR_HEAD_SHA` set to such a range (origin/main..PRV-13's head); passes with the fix
     and fails without it.
  2. In PRV-36's own PR range, the check still fails when a row follows D19. T: manual, same command with a range
     whose head is PRV-36's commit plus a planted row after D19; fails on "D19 is not the register's last row". The
     unmodified PRV-36 range passes.
  3. D19's signed line still has to exist once and follow D16 in every PR. T: manual, a later-PR range whose head
     drops D19's line fails on "D19's signed line is missing" (checked by `d19PlaceProblems` for a register without
     it).
  4. Nothing else changes: the diff is `d19PlaceProblems`, its D19-test call and the `prv36ScopeProblems` argument,
     plus this ticket. T: manual, `git diff --stat origin/main` lists only those two files, and the full
     `fidelity-harness.spec.ts` in PR mode against origin/main passes.
