# seth-cv spec: gate the deviations check to PRV-38's own PR

**Planned:** Sonnet, XS

- **Goal:** `e2e/seth-cv.spec.ts › PRV-38 fidelity rows` asserts that `docs/boards/deviations.md` is unchanged
  between the PR base and head whenever a PR range is set. That belongs to PRV-38's own PR only. Now that PRV-38
  is on main it fails every later PR that adds a deviation row (PRV-12's PR #49 failed on it). Run the check only in
  PRV-38's own PR, the way the spec's scope test already does.
- **Depends on:** PRV-38 (merged).
- **Scope:**
  - **Files:** may touch only `e2e/seth-cv.spec.ts` (the deviations check in `PRV-38 fidelity rows`) and
    `docs/tickets/PRV-40.md`. `docs/boards/merged.json` is not touched: it lists tickets that build a board row,
    and this one builds none.
  - The check runs when `ownPr()` returns a range (the PR base does not hold the spec yet), and is not asserted
    otherwise. Its assertion and message stay as they are.
- **AC:**
  1. In a later PR (base holds `e2e/seth-cv.spec.ts`) whose head adds a deviation row, `PRV-38 fidelity rows`
     no longer fails on `deviations.md`. T: manual, `seth-cv.spec.ts -g "PRV-38 fidelity rows"` with
     `PR_BASE_SHA`/`PR_HEAD_SHA` set to such a range; passes with the fix and fails without it.
  2. In PRV-38's own PR range (base without the spec), the check still fails when `deviations.md` changes. T:
     manual, same command with a planted `deviations.md` change; fails on "deviations.md equals the PR base".
  3. Nothing else changes: the diff is the deviations check in the spec plus this ticket. T: manual, `git diff
     --stat` lists only those two files.
