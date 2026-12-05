PRV-39
# Main's suite passes again

**Planned:** Opus (debugging), M, wave 4, priority: blocks every ticket's ui-verify

- **Goal:** On main at e612936, the full Playwright suite on Chromium (the ui-verify run, `--workers=1`) has failing tests that are unrelated to any open ticket. Every ticket's ui-verify therefore comes back FAIL. Find each root cause and fix it, so that main's full suite passes.
- **Evidence:**
  - Every test below failed both in the PRV-9 ui-verify run (2026-12-05) and in a clean detached worktree of 8467e44 (PR mode, `--retries=0`). PRV-9 touched none of their code.
    1. On a clean checkout of the PR head, the four tests in Evidence pass in PR mode with `--retries=0`, `--workers=1`, on Chromium, in one invocation with `--repeat-each=3`, so 12 of 12 pass. That run uses this shared machine as ui-verify does: under the suite lock, alongside whatever agents are working. The log records `uptime` and `free -m` at the start and the end. T: the four tests named in Evidence items 1–4 (`e2e/fidelity-harness.spec.ts` ×2, `e2e/lab.spec.ts`, `e2e/profiles.spec.ts`), `--repeat-each=3`.
  2. For each of the four, a plant of the regression it exists to catch still fails it after the fix. Plants:
     - (1) the regenerated spec differs by one byte;
     - (2) one kind of drift is dropped from the rows comparison;
     - (3) the turntable keeps turning after pause;
     - (4) a 200 ms photo fade is removed from the built page.
     Apply one plant at a time. For each, record its paired test failing on an assertion that detects the planted regression (not a timeout or an unrelated error), then revert the plant and record the test passing. T: the four tests named in Evidence items 1–4, paired in order with plants (1)–(4).
  3. `docs/tickets/PRV-39.md` has a table with one row per test named in Evidence, the flakes included. Each row gives the root cause and either the fix commit or "left alone" with a reason. Nothing that passes on rerun is silenced. T: `e2e/prv-39.spec.ts › every evidence test has a recorded cause`. It checks that every Evidence test title has a row, with a cause and either a commit sha that exists in the branch or a reason.
  4. Nothing else changed.
     - **Diff:** it touches only test, harness, fixture and capture files, plus `docs/tickets/PRV-39.md` and `docs/boards/merged.json`, whose only change is `PRV-39` appended last (the epic's convention for every merged ticket).
     - **Builds:** the PR base and the PR head are built with `next build`, and the comparisons ignore the build-id directory. The set and sha256 of every file under `.next/static/chunks/` match, and every `.next/server/app/**/*.html` matches byte for byte, with the build id normalised.
     - **Guard:** `guards.spec › JS within baseline` passes.
     T: `e2e/prv-39.spec.ts › only tests and harness changed`, and `guards.spec › JS within baseline`.
  5. The full suite passes once on the PR head, run the way ui-verify runs it (`ui-verify-run`, one worker, the orchestrator runs it). Its `results.json` shows `unexpected: 0` and `flaky: 0`. T: `prv-39-verification › full Chromium suite passes under ui-verify`. The orchestrator runs `ui-verify-run` on the PR head, checks for a zero exit, and checks that its `results.json` reports `unexpected: 0` and `flaky: 0`.
- **Known gaps (ticket audit, 2 rounds, final fix pass 2026-12-05):**
  - Round 2's first point, that Evidence doesn't name the four tests, is refuted. Evidence items 1–4 give each test's file and full title. The AC now point at them explicitly.
  - AC1's load is the shared machine as it actually runs, not a synthetic load generator. A pass under lighter load than a later ui-verify run is possible.
