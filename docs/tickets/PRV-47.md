# CI: split the Playwright suite across five runners

**Planned:** Opus, S

- **Goal:** CI's `test` job runs the whole Playwright suite on one runner with one worker. It took 3 h 17 min on
  PRV-45's PR (run 48089204072, with a one-off 75-minute browser install) and about 2 h on the runs either side of it,
  and every PR waits on it. Cut it to under an hour by running the suite on five GitHub-hosted runners at once (the
  repo is public, so the runners are free). Every test still runs once, with the same env, retries and one worker,
  and the check named `test` still gates merges and deploys.
- **Why lanes, not plain `--shard=k/N`:** Playwright's `--shard` slices the suite by test count, in project order
  (chromium, firefox, webkit, Mobile Chrome, Mobile Safari), and nearly all of the run time is in chromium: on run
  48089204072, 109.7 of the tests' 117.7 minutes, 58.1 of them in `fidelity-harness.spec.ts` (two of its tests take
  21.8 and 24.3 minutes) and 13.2 in `fidelity.spec.ts`'s one test. Measured against that run's per-test times,
  `--shard=1/N` would hold 110, 110 and 105 minutes for N = 4, 5 and 6, and every other shard under 7. So each shard
  is a lane of filters instead, two of them further halved with `--shard` (counts and times on d9d5067):
  1. chromium, `fidelity-harness.spec.ts` (`--grep`), `--shard=1/2`: 55 tests, about 23 min
  2. the same, `--shard=2/2`: 55 tests, about 36 min
  3. chromium, every other file (`--grep-invert`), `--shard=1/2`: 250 tests, about 34 min
  4. the same, `--shard=2/2`: 240 tests, about 18 min
  5. firefox, webkit, Mobile Chrome and Mobile Safari: 2,400 tests, about 8 min

  Each shard also installs, builds (the webServer's `next build`) and installs browsers, about 5 minutes on past
  runs, so the slowest is about 41 minutes. The `--grep` and `--grep-invert` lanes use the same pattern, so between
  them they hold every chromium test whatever its file is called; lane 5 names the four other projects, and the
  `test` check fails if the lanes ever stop covering the suite (a new project, say).
- **Depends on:** nothing. Start from main (d9d5067).
- **Scope:**
  - **Files:** `.github/workflows/ci.yml` (the `test` job and a new `test-result` job) and `docs/tickets/PRV-47.md`.
    Nothing else.
  - The `test` job (its id stays `test`, which `guards.spec.ts` reads and `deploy` needs) becomes a five-entry
    matrix with `fail-fast: false`, each entry named `test shard k/5`. Each keeps today's steps (checkout with full
    history, Node 20 with the npm cache, `npm ci`, `npx playwright install --with-deps`, `npm run test:e2e` with
    `PR_HEAD_SHA` and `PR_BASE_SHA`, the report upload), with its lane's arguments after `npm run test:e2e --`. Each
    also lists its tests before running them and uploads that list after they pass.
  - A new job, `test-result`, named `test`, needs the matrix, runs `if: always()`, and fails unless the matrix's
    result is `success` (a failed, cancelled or skipped shard fails it), all five shard lists were uploaded, and
    those lists, together, equal the unsharded `--list` with no test twice. Lists are `--list --reporter=json`, and
    each test is compared as one id: project id and name (empty for an unnamed project), file, line and column, title
    path and Playwright's test id. The listing and comparison steps run with `shell: bash` (pipefail).
  - `deploy` needs `test-result` as well (amended 2026-12-09, below). Otherwise no change to `playwright.config.ts`
    (`fullyParallel`, `retries: 2` and `workers: 1` on CI, the webServer), any test, `package.json`, the triggers, or
    the `lint-and-type-check`, `build` and `deploy` jobs.
- **AC:**
  1. **Five shards, each run as today.** `ci.yml` has a `test` job with a five-entry matrix, `fail-fast: false`,
     named `test shard 1/5` to `test shard 5/5`, each on ubuntu-24.04 with today's steps and env and its lane's
     arguments. actionlint reports nothing. T: manual, `docker run --rm -v "$PWD/.github/workflows/ci.yml:/w/ci.yml:ro"
     -w /w rhysd/actionlint:1.7.7 ci.yml` exits 0; `guards.spec.ts › guards › serves on E2E_PORT` (its checks on the
     `test` job's checkout, `npm run test:e2e` step and PR env) passes, `-g`, chromium.
  2. **Every test in exactly one shard.** With CI's env (`CI=true`, `GITHUB_EVENT_NAME=pull_request` and both PR
     SHAs set), the five lanes' `--list` outputs together equal the unsharded `--list` (3,000 tests on d9d5067, 3,135
     on 543fd35), with no test in two lanes. T: manual, the command in Notes prints the per-shard counts and "suite: N
     tests; shards: N" and exits 0; on CI, the `test` check's "The shards ran every test once" step.
  3. **One `test` check that fails unless every shard passed.** The job named `test` needs the matrix, runs
     `if: always()`, and exits non-zero when `needs.test.result` is anything but `success`, when a shard's list is
     missing (a shard uploads its list only after its tests pass), or when the lists repeat or miss a test. T: manual,
     the gate's checking step run locally on the five lists (exit 0), with one list removed (exit 1, "shard 3/5
     uploaded no test list"), with one list doubled (exit 1, "tests in more than one shard"), and with an unnamed
     sixth project planted in `playwright.config.ts` (exit 1, "tests in no shard: 627", the ids naming project "");
     on CI, the PR's checks show `test` and `test shard 1/5` to `test shard 5/5`.
  4. **Under an hour.** On this PR's CI run, every `test shard k/5` job finishes in 45 minutes or less and the `test`
     check completes under an hour after the workflow starts. T: manual, `gh run view <run> --json jobs` start and end
     times.
  5. **Nothing uploaded today is dropped.** Each shard uploads its HTML report as `playwright-report-shard-k`
     (`if: always()`, 30 days), as the single job uploaded `playwright-report`. T: manual, the PR run's artifacts list
     the five reports.
  6. **Same tests, same outcome.** Every shard gets the same env, so own-PR and PR-mode checks decide the same way on
     every shard; the five reports together hold every test the unsharded `--list` holds and no unexpected result.
     T: manual, sum of the five reports' stats on the PR run; the order-dependence review in Notes.
  7. **Nothing else changes.** Against main, the PR's diff is `.github/workflows/ci.yml` (M) and
     `docs/tickets/PRV-47.md` (A); in `ci.yml` the triggers and the `lint-and-type-check` and `build` jobs are
     unchanged, and `deploy`'s only change is `test-result` added to its `needs`. T: manual, `git diff --name-status
     <base>...HEAD` and `git diff <base>...HEAD -- .github` (hunks only in the `test` job, the new job and `deploy`'s
     `needs` line).
- **Notes:**
  - **Partition check (AC2), command:** with `CI=true GITHUB_ACTIONS=true GITHUB_EVENT_NAME=pull_request
    PR_BASE_SHA=<base> PR_HEAD_SHA=<head>`, run each lane's "List this shard's tests" step as written in `ci.yml`
    (`PLAYWRIGHT_JSON_OUTPUT_FILE=<dir>/shard-list.json npx playwright test --list --reporter=json <lane>`), place the
    five files as `<tmp>/shard-lists/shard-list-k/shard-list.json`, and run the gate's "The shards ran every test once"
    step with `RUNNER_TEMP=<tmp>` under `bash -eo pipefail`. Pass `--reporter`: the config's `html` reporter rewrites
    `playwright-report/`, which is tracked.
  - **Partition check, recorded 2026-12-09** on 543fd35 (52cf253 plus main at 16ac72a, which adds PRV-46's tests):
    shards list 69, 68, 250, 240 and 2,508 tests, the suite 3,135, gate exit 0, in PR mode and in push mode.
  - **Unnamed projects (Sol diff audit, finding 1).** The first gate compared `--reporter=list` lines starting with
    `[`, and Playwright prints that prefix only for a named project, so an unnamed project's tests (627 with the
    plant above) were left out of both sides and the gate passed. The JSON ids carry the project id, which
    Playwright makes unique, so such tests now show as "tests in no shard".
  - **Order dependence, reviewed 2026-12-09.** No global setup or teardown, so nothing runs once per run that a
    shard could miss. Every file a test writes goes to its own `mkdtemp` directory; the only repo path read that no
    commit holds, `.cache/boards/`, is never written on CI (no runtime URL there), so those tests skip on every shard
    as they do today. Module-level state is per-worker caching (lazily built throwaway sites, a parsed tree, chunk
    ids) or per-process counters for in-process route calls, recomputed in each shard. The two `mode: "default"`
    describes (`outcomes.spec.ts`, `case-template.spec.ts`) stay whole in one shard (Playwright shards them as one
    group). Test groups whose `beforeAll` starts a fixture server (`fidelity-harness.spec.ts › against the fixture
    site`) or makes a temp directory (`cv.spec.ts`) run the hook once in each shard that holds some of their tests,
    as they already do whenever a worker restarts after a failure. Nothing found that needs another file's test to
    have run first, in the same process or earlier.
  - **Balance drifts.** Lanes are fixed by file and project, and `--shard` halves by test count, so a new long test
    lands wherever its position puts it. Re-measure from the shard reports if a shard nears 45 minutes.
  - **Deploy (amended 2026-12-09, orchestrator decision on Sol's diff audit, finding 2).** `deploy` needed the job
    with id `test`, now the matrix, so production would deploy after five green shards even if `test-result` found a
    test missing or repeated. `deploy`'s `needs` gains `test-result`, so production waits on the `test` check too.
    That one line is the only change to `deploy`.
  - **Retries.** CI keeps `retries: 2`; a failing 24-minute test retried twice runs for over an hour on its shard, as
    it would have on the single job.
