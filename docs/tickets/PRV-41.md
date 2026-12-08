# photos spec: gate the last-merged check to PRV-16's own PR

**Planned:** Sonnet, XS

- **Goal:** `e2e/photos.spec.ts › PRV-16 fidelity rows` asserts that `PRV-16` is the last entry of
  `docs/boards/merged.json`. That holds only in PRV-16's own PR. Now that PRV-16 is on main it fails every later PR
  that appends a ticket (PRV-12's PR #49 failed on it: Expected "PRV-16", Received "PRV-12"). Run that one assertion
  only in PRV-16's own PR, the way the spec's scope test already does.
- **Depends on:** PRV-16 (merged).
- **Scope:**
  - **Files:** may touch only `e2e/photos.spec.ts` (the last-entry assertion in `PRV-16 fidelity rows`) and
    `docs/tickets/PRV-41.md`. `docs/boards/merged.json` is not touched.
  - The last-entry assertion runs when `ownPr()` returns a range (the PR base does not hold the spec yet). The
    `toContain("PRV-16")` assertion stays unconditional. The assertion and its message stay as they are.
- **AC:**
  1. In a later PR (base holds `e2e/photos.spec.ts`) whose head appends a ticket to `merged.json`,
     `PRV-16 fidelity rows` no longer fails on the last entry. T: manual, `photos.spec.ts -g "PRV-16 fidelity
     rows"` with `PR_BASE_SHA`/`PR_HEAD_SHA` set to such a range; passes with the fix and fails without it.
  2. In PRV-16's own PR range (base without the spec), the check still fails when the last entry is not
     `PRV-16`. T: manual, same command with a planted `merged.json`; fails on the last-entry assertion.
  3. Nothing else changes: the diff is the last-entry assertion in the spec plus this ticket. T: manual,
     `git diff --stat` lists only those two files.
