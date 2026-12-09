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
  is a lane of filters instead, two of them further halved with `--shard`:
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
    result is `success` (a failed, cancelled or skipped shard fails it) and the uploaded lists, together, equal the
    unsharded `--list` with no test twice.
  - No change to `playwright.config.ts` (`fullyParallel`, `retries: 2` and `workers: 1` on CI, the webServer), any
    test, `package.json`, the triggers, or the `lint-and-type-check`, `build` and `deploy` jobs.
- **AC:**
  1. **Five shards, each run as today.** `ci.yml` has a `test` job with a five-entry matrix, `fail-fast: false`,
     named `test shard 1/5` to `test shard 5/5`, each on ubuntu-24.04 with today's steps and env and its lane's
     arguments. actionlint reports nothing. T: manual, `docker run --rm -v "$PWD/.github/workflows/ci.yml:/w/ci.yml:ro"
     -w /w rhysd/actionlint:1.7.7 ci.yml` exits 0; `guards.spec.ts › guards › serves on E2E_PORT` (its checks on the
     `test` job's checkout, `npm run test:e2e` step and PR env) passes, `-g`, chromium.
  2. **Every test in exactly one shard.** With CI's env (`CI=true`, `GITHUB_EVENT_NAME=pull_request` and both PR
     SHAs set), the five lanes' `--list` outputs together equal the unsharded `--list` (3,000 tests on d9d5067), with
     no test in two lanes. T: manual, the command in Notes prints the per-lane counts, "duplicates 0" and "missing 0";
     on CI, the `test` check's "The shards ran every test once" step.
  3. **One `test` check that fails unless every shard passed.** The job named `test` needs the matrix, runs
     `if: always()`, and exits non-zero when `needs.test.result` is anything but `success`, when a shard's list is
     missing (a shard uploads its list only after its tests pass), or when the lists repeat or miss a test. T: manual,
     the gate's checking script run locally on the five lists (exit 0), with one list removed (exit 1, the diff names
     the missing tests) and with one list doubled (exit 1, "tests in more than one shard"); on CI, the PR's checks
     show `test` and `test shard 1/5` to `test shard 5/5`.
  4. **Under an hour.** On this PR's CI run, every `test shard k/5` job finishes in 45 minutes or less and the `test`
     check completes under an hour after the workflow starts. T: manual, `gh run view <run> --json jobs` start and end
     times.
  5. **Nothing uploaded today is dropped.** Each shard uploads its HTML report as `playwright-report-shard-k`
     (`if: always()`, 30 days), as the single job uploaded `playwright-report`. T: manual, the PR run's artifacts list
     the five reports.
  6. **Same tests, same outcome.** Every shard gets the same env, so own-PR and PR-mode checks decide the same way on
     every shard; the five reports together hold all 3,000 tests and no unexpected result. T: manual, sum of the five
     reports' stats on the PR run; the order-dependence review in Notes.
  7. **Nothing else changes.** Against d9d5067, the diff is `.github/workflows/ci.yml` (M) and
     `docs/tickets/PRV-47.md` (A); in `ci.yml` the triggers and the `lint-and-type-check`, `build` and `deploy` jobs
     are unchanged. T: manual, `git diff --name-status d9d5067 HEAD` and `git diff d9d5067 HEAD -- .github` (hunks
     only in the `test` job and the new job).
- **Notes:**
  - **Partition check (AC2), command:** for each lane, `npx playwright test --list --reporter=list <lane> | grep '^  \['`
    with `CI=true GITHUB_ACTIONS=true GITHUB_EVENT_NAME=pull_request PR_BASE_SHA=<base> PR_HEAD_SHA=<head>`, then
    compare the sorted union with the unsharded list (`sort | uniq -d` for duplicates, `comm` for missing and extra).
    Use `--reporter=list`: the config's `html` reporter rewrites `playwright-report/`, which is tracked.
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
  - **Deploy.** `deploy` is unchanged and still needs the job with id `test`, now the matrix, so it waits for every
    shard and is skipped if any fails. It does not wait for `test-result`, so the partition check gates merges (the
    `test` check) but not a deploy; making it do so would mean editing `deploy`, out of scope here.
  - **Retries.** CI keeps `retries: 2`; a failing 24-minute test retried twice runs for over an hour on its shard, as
    it would have on the single job.
