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

## Amendment (orchestrator, 2026-12-05)

- **Scope.** One app change is allowed: `components/range/fragments/turntable/Demo.tsx` records the turntable's held angle once its pause has taken hold, not at the click. The pause takes hold a frame after the click, so a reopened plate drew the cube one frame (16.67 ms, about 0.43°) behind where it had visibly stopped. That is a real defect, and fixing it makes visitors see what they should. Nothing else in the app changes.
- **AC4.** The PR base and head builds are identical except for the chunk(s) and server HTML that contain the turntable, and `guards.spec › JS within baseline` passes.

## Root causes

One row per failure of each test named in Evidence, in the PRV-9 ui-verify run and the clean `8467e44` run. On a quiet host (1-minute load about 2.5) all four pass at `e612936` when run on their own, so each failure depends on the host's load.

| Test | Run | Root cause | Fix |
| --- | --- | --- | --- |
| `e2e/fidelity-harness.spec.ts › fidelity harness › runs from an empty cache, regenerates exactly, refuses a mismatched runtime` | PRV-9 | The nested fixture run's `fx/gallery` motion. Motion is taken while the photo's 300 ms fade-in has not yet begun (still pending, or at its first instant), so the photo is at opacity 0, is no key, and its fade goes to `frame:0`. Taken straight after the click, a probe gives exactly that pair every time; with the capture's waits on a quiet host the fade is 50 to 117 ms in and keyed right. The same reading of keys from the page at the take also fails the other way, once a fade has ended: PRV-16's post gallery gave a faded-out photo's fade to `frame:0` and the incoming photo's fade to `image:0`. The last step's fades now make their elements keys whether they are still to begin, running or ended, as they are mid-fade on a quiet host; a fade an earlier step settled is still read as it ended, as the references record it. | `8d94f62`, `6491844` |
| `e2e/fidelity-harness.spec.ts › fidelity harness › runs from an empty cache, regenerates exactly, refuses a mismatched runtime` | 8467e44 | The fixture regen's click on "Two" passed every actionability check and its input was then not acknowledged within the capture's 5 s click timeout. | left alone: the renderer was starved (that run was about 27 times slower than a quiet host: the rows test took 124 s against 4.5 s); no defect in the capture or the board was found, and a longer click timeout would be a bigger tolerance with no measured reason. |
| `e2e/fidelity-harness.spec.ts › fidelity harness › a rows row still reports each kind of drift` | both | The synthetic list's capture (`listCapture`) took motion and measured 50 ms after `animate()`. When no frame was drawn in those 50 ms the fade was still at its first instant, so the animated title sat at opacity 0: it dropped out of the copy, keys and rows, and its fade went to the row. Which page lost its title varied run to run. | `8d94f62`, `56b820c` |
| `e2e/lab.spec.ts › turntable` | both | An app defect. The Pause handler stored the cube's angle at the click, but the CSS pause takes hold a frame later, so a reopened plate drew the cube 16.67 ms (about 0.43°) behind where it had stopped; a probe saw that in 10 of 10 runs. The test passed only when it read the stopped angle before the pause took hold. | `3015907`, `65de4b0` |
| `e2e/profiles.spec.ts › PRV-10 fidelity rows` | PRV-9 | The same as the first row: the gallery's 200 ms fade-in had not begun when motion was taken, so `image:1`'s fade went to `frame:0`. | `8d94f62`, `6491844` |
| `e2e/profiles.spec.ts › PRV-10 fidelity rows` | 8467e44 | `route.fetch: socket hang up` on a font. The capture fetched fonts through Playwright's kept-alive agent, and `next start` closes an idle socket after 5 s: a socket the server had closed while the runner was busy was reused, and reset. A probe server that resets a reused socket gives the same `route.fetch: socket hang up` every time; fetched again once on a reset (Playwright's `maxRetries`, which retries only ECONNRESET), every font loads. Asking for `connection: close` instead (`d39a9be`) broke the fixture site's proxied fonts. | `fc0a644` |
