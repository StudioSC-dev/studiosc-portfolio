PRV-17
# The `blog-post` skill

**Planned:** Sonnet, then Opus, M, wave 5

- **Goal:** the owner writes a post by handing over notes and photos (no CMS, owner 2026-11-19). The skill does
  the rest up to a PR, and covers both kinds: life posts and work posts, including the epic posts the estate
  rule requires.
- **Depends on:** PRV-1 (committed denylist, shared privacy scanner and `e2e/fixtures/urls.json`), PRV-14 (post
  schema), PRV-16 (photo command and `<Gallery>`).
- **Writers, in order on one branch:** Sonnet writes the fixtures and the failing tests from the AC. Then Opus
  writes the skill, the voice guide and the pre-flight script to make them pass.
- **Files:** may touch only `.claude/skills/blog-post/`, `scripts/post-preflight.ts`, the `preflight` script in
  `package.json`, `e2e/fixtures/` (the fixture posts and photos) and `e2e/post-preflight.spec.ts`.
- **Scope:** `.claude/skills/blog-post/SKILL.md`, `voice-guide.md` beside it, and `scripts/post-preflight.ts`
  (`npm run preflight -- <slug>`). The flow:
  1. **Input:** the category; a few lines of notes, or the epic or ticket for a work post; photo paths; an
     optional `projectSlug`. Life posts require at least one photo; work posts may omit photos. Accept a supplied
     publication date, including a backdated one. If anything material is missing, it asks once.
  2. **Photos:** `npm run photos -- <slug> <files…>` runs before anything else is written into the repo (skipped for a work post with no photos). It
     drafts alt text from each photo, which the owner can edit in the PR.
  3. **Draft:** `content/blog/<slug>.mdx` with valid frontmatter (title, description, date, author, category,
     and `projectSlug` when given); the supplied publication date is preserved, and a life post includes its
     processed photos in PRV-16's `<Gallery>` with drafted alt text and captions. The voice guide sets the husband-and-wife "we" and plain words, and bans
     AI-tell patterns (lists of three, colon lists, "nothing ships until"). It invents no fact beyond the notes
     or the ticket. For a life post, a processed photo is the required `cover`, with `src`, `width`, `height` and
     `alt` taken from the processed variant and its drafted alt text.
  4. **Pre-flight:** deterministic, in the script, never left to the model. It prints one line per failure,
     with file, line and rule:
     - the frontmatter passes `lib/posts-schema.ts`;
     - every image the post uses, and every file in `public/blog/<slug>/`, passes `scripts/image-metadata.ts`;
     - every `<Photo>`, cover, case screenshot and Markdown image has alt text, with no `TODO` left (a case screenshot
       embedded in the post is checked on its actual `<Photo>` or Markdown image reference);
     - nothing matches PRV-1's committed denylist (`e2e/support/denylist.ts`);
     - nothing matches a literal in the private list: a file outside the repo, at the path in
       `PREFLIGHT_PRIVATE_LIST`, so it works in every worktree. The owner keeps it: the lab domain and
       hostnames, GSS-internal names and home addresses. CV-level client facts, as on `/seth`, pass. Pre-flight
       fails if the variable is unset, the file is missing, or the path is inside the repo (default, §6 Q15);
     - `--no-private-list` is the explicit CI mode: it skips only this check, and says so in its output;
     - no currency amount appears, unless the frontmatter sets `madeUpFigures: true`; then the PR body lists
       each amount for the owner (default, §6 Q16);
     - `npm run build` passes, run last.
  5. **Hand-off:** stage the draft and its generated photos, then branch `seth/post-<slug>`, a one-line lowercase commit with no body and no attribution, a
     push, and `gh pr create` asking for the owner's read. It never merges. `--dry-run` stops after pre-flight.
- **AC:**
  1. In an isolated checkout, the skill's documented dry-run flow runs for a life post with an EXIF photo and for
     a work post sourced from an epic or ticket. Photo processing runs before the draft is written, the variants
     are clean and the original stays outside the checkout. Both drafts pass pre-flight with the build stubbed
     (proven in AC7). The life draft preserves the supplied backdated date, uses a processed variant for its cover, and includes the
     processed photos in a `<Gallery>` with filled alt text and captions. The work example supplies no photos, skips
     the photo command, and preserves the supplied `projectSlug`. Both stop before branch creation, commit, push or
     PR creation. `SKILL.md` directs both drafting flows to apply `voice-guide.md` and limits factual claims to the
     supplied notes, epic or ticket; the guide requires the husband-and-wife "we" and plain wording and bans each
     pattern named in Draft. T: `post-preflight.spec.ts › dry run strips and
     passes`.
  2. With required input missing, the skill asks once and stops before writing if it is still missing. A failed
     photo command stops before drafting. Failed pre-flight stops before hand-off. T: `post-preflight.spec.ts ›
     incomplete input and failed steps stop the flow`.
  3. In local and `--no-private-list` modes, run valid post fixtures containing one synthetic match for each
     applicable PRV-1 committed denylist rule. Each fails through PRV-1's shared scanner and reports the post's file,
     line and rule. A fixture with permitted CV-level client facts passes in both modes. T: `post-preflight.spec.ts › private path fails clearly`.
  4. Independently omitting the alt text, leaving it blank, or setting it to `TODO` on a `<Photo>`, a cover, a case
     screenshot embedded in the fixture post and a Markdown image each exits non-zero and names the file, line and offending image. T:
     `post-preflight.spec.ts › missing alt fails clearly`.
  5. A metadata-bearing image referenced by the post from elsewhere in `public/` and a metadata-bearing
     unreferenced image under `public/blog/<slug>/` each fail pre-flight independently, naming the file and rule. T: `post-preflight.spec.ts › dirty images
     fail`.
  6. With the build stubbed, pre-flight validates frontmatter through `lib/posts-schema.ts`. Fixtures with
     `category: blog`, an invalid ISO date, an unknown `projectSlug`, or a missing required life cover each fail
     independently and identify the rejected field. The category error also names the allowed values. T:
     `post-preflight.spec.ts › bad category fails`.
  7. With no command override, pre-flight runs `npm run build` as its final check on a valid fixture and passes
     its result through. An earlier validation failure stops the build from running. With `PREFLIGHT_BUILD_CMD`
     set to a failing command, pre-flight exits non-zero and names the build step. T:
     `post-preflight.spec.ts › build gate`.
  8. With `PREFLIGHT_PRIVATE_LIST` unset, missing, or pointing inside the repo, local pre-flight exits non-zero and
     says how to fix it. A synthetic literal from an external test list fails with the post's file, line and
     rule. The same otherwise-valid post passes under `--no-private-list` and prints the skip notice. A currency
     amount fails in both modes when `madeUpFigures` is absent or false, and passes in both when it is true. T:
     `post-preflight.spec.ts › private list and figures`.
  9. After a successful non-dry run, the documented hand-off uses branch `seth/post-<slug>`, a lowercase one-line
     commit with no body or attribution, a push, and `gh pr create` asking for the owner's read. The PR body
     lists every currency amount when `madeUpFigures: true`. The hand-off holds zero merge commands. Run
     the documented local Git commands in an isolated fixture checkout and verify that the commit contains the draft
     and generated photos. Stub the push and `gh pr create` to verify their arguments and the PR body. T:
     `post-preflight.spec.ts › hand-off never merges`.
  10. The diff against the PR base touches only the paths in this ticket's Files scope bullet. Any other path fails.
     Compare `package.json` with the PR base and fail if any value outside `scripts.preflight` changes.
     Every URL in `e2e/fixtures/urls.json` at the PR base keeps its status (a 308 still leads to a 200) and its
     shared navigation links; routes that later tickets build may still answer 404. T: `post-preflight.spec.ts ›
     changes stay within PRV-17 scope`.
- **No ui-verify:** no page changes.

## Amendment (writer, 2026-12-06)

1. **Stacked on PRV-16.** PRV-16 (`npm run photos`, `<Photo>`, the variant manifest) is not on main, so this branch sits on PRV-16's head `37d708c` by the orchestrator's ruling. Local PR runs use `PR_BASE_SHA=37d708cf83205c3e1082f7a35a9dad9f4d5d74ce`. AC10 reads the base from `PR_BASE_SHA` and the merge base, never a fixed commit. The branch is rebased onto main after PRV-16 merges; the orchestrator does that.
2. **The hand-off is part of the script.** `npm run preflight -- <slug>` without `--dry-run` runs pre-flight and then the hand-off (branch `seth/post-<slug>`, one-line commit `add the <slug> post`, push, `gh pr create --body-file -`). A script is the only way a test can prove "failed pre-flight stops before hand-off" and "zero merge commands". It refuses when something else is already staged or the branch exists. SKILL.md step 5 documents it.
3. **How the tests drive the flow.** The model-driven steps (asking once, drafting) cannot be run deterministically. The tests run the documented commands in the documented order against fixture drafts (`e2e/fixtures/post-skill/`) in a throwaway git checkout with the build stubbed, and assert the wording of `SKILL.md` and `voice-guide.md` for the steps no script performs. AC9 pushes to a real local bare repository, which proves the push and is stronger than a stub, and puts a `gh` shim first on `PATH` that records its arguments and body.
4. **AC10 scope.** `docs/tickets/PRV-17.md` (this record) is allowed. `e2e/fixtures/` may gain files but not change one, so `urls.json` and every earlier fixture are untouched. The URL and navigation comparison builds the PR base and serves it on a port in 4900-4999, as PRV-16's scope test does.
5. **Placeholder check.** Pre-flight rejects `TODO` anywhere in an alt text or caption (PRV-16's build rejects it at the start of one). Stricter on purpose: the owner can edit a drafted value, never ship a half-filled one.
6. **Scanned files.** The denylist and the private list scan the post and every text file in `public/blog/<slug>/` (the manifest); the private list also scans binary photos. Output names the rule and line, never the matched text.
7. **Output format.** One line per failure: `<file>:<line>: <rule>: <message>`, with rules `frontmatter`, `image-metadata`, `alt`, `denylist`, `private-list`, `currency`. A failure of the build prints `build step failed: <command> exited <n>` and exits with that code.

8. **Fix round (audit at a7bbae4).** The hand-off is now fail-closed: it runs only after every check, the private list included, ran and passed in the same invocation. `--no-private-list` is check-only CI mode and never hands off. Failure lines carry the rule and line only; a path or address from the draft is printed only when no rule matches it (otherwise `[withheld]`), and parser and schema messages are replaced by fixed text. The hand-off branches `seth/post-<slug>` from a freshly fetched `origin/main`, stages the exact files (the post, `photos.json` and the variants it lists), refuses when tracked files are changed, when the branch exists here or on origin, or when the finished branch holds anything but that one commit and those files, and never forces a push. It prints the pull request link `gh` returns.
9. **New rules.** `file-access` (the draft or an asset is missing, unreadable, or reached through a symbolic link), `image-source` (an image the site cannot render: `<Photo>` and the cover must be variants in `photos.json`; a Markdown image or `<img>` must be on the studio's Cloudinary account) and `staging` (a file in `public/blog/<slug>/` that `photos.json` does not list). Images are found by parsing the MDX tree, so reference-style, multiline and angle-bracket forms and `<img>` are checked, and `todo` in any case is a placeholder.
10. **Documented screenshots.** A case screenshot is processed with `npm run photos` and embedded as `<Photo>`, because the site renders a local-path Markdown image nowhere (its image loader accepts only the studio's Cloudinary account). AC4's work fixture uses a Cloudinary Markdown image. The documented `<Photo>` case is built by the real renderer in the `documented screenshot builds` scenario under AC4.
11. **Currency.** Amounts cover symbols, ISO codes before or after a number, currency words, thousands and decimal separators in either convention, and extra spaces; the PR body lists every amount, repeats included.
12. **Privacy guidance.** SKILL.md has a "Privacy first" section before photos and drafting, including the CV-level client exception, and tells the agent not to relay a failed command's output or original paths.

13. **Final fix pass.** Diagnostics now name a file only by role (`post`, `manifest`, `photos`, `photo-<n>` in name order) and never print text from a file, a file name or the slug; the image-metadata message is fixed text. The hand-off hashes every file at validation, re-checks the hashes after the build, fetches `origin main` with an explicit refspec and `--no-tags`, branches from the fetched commit, neutralises `push.followTags`, mirror and prune settings on the command line, verifies the staged and committed blobs, pushes one explicit refspec and confirms the remote ref equals the commit. A refusal after the branch is made removes the local branch. A commit hook that changes bytes now stops the hand-off; format the file first.
14. **Manifest and encoding.** A file is publishable only if it is a `.webp` listed in this post's `photos.json` with whole-number dimensions and it exists; a listed variant that is missing fails. The draft and the manifest must be plain UTF-8 with no NUL byte (rule `encoding`), so a NUL cannot switch the text checks off. The folder and manifest types are checked with `lstat` before anything is read, so a linked manifest or a dangling folder link fails.
15. **Images and currency.** The first definition of a reference label wins; an image element that repeats or spreads a property fails; `todo` in any case anywhere in alt text or a caption fails (stricter than PRV-16 on purpose). Currency adds suffix symbols (`24 €`), more ISO codes (`500 RUB`), regional dollar prefixes (`US$ 24`) and magnitude words (`12.5 million dollars`); the list is a fixed bounded regex.

## Plants

Each check was shown failing against broken code, then the code was restored (logs in the writer's scratch folder, run with the build-less config; the passing run is the full PR-mode run).

- AC1 `dry run strips and passes`: the `--dry-run` stop disabled (the flow reaches the hand-off); the "Colon lists" ban removed from `voice-guide.md`; the `voice-guide.md` reference removed from step 3b of `SKILL.md`.
- AC2 `incomplete input and failed steps stop the flow`: pre-flight failures no longer stop the run (the build runs and the missing post passes); "ask once" changed to "ask twice" in `SKILL.md`.
- AC3 `private path fails clearly`: the denylist scan removed from the script.
- AC4 `missing alt fails clearly`: blank alt text accepted.
- AC5 `dirty images fail`: the scan of `public/blog/<slug>/` removed; separately, the check of referenced images removed.
- AC6 `bad category fails`: the list of allowed categories dropped from the message.
- AC7 `build gate`: the default build command replaced with `true`.
- AC8 `private list and figures`: an unset `PREFLIGHT_PRIVATE_LIST` treated as a skip; separately, the currency check turned off.
- AC9 `hand-off never merges`: `--auto` added to the `gh pr create` call.
- AC10 `changes stay within PRV-17 scope`: a stray `app/plant.txt` commit; separately, a `package.json` version bump commit.

Fix-round plants (each fails its test on the broken code, then restored):

- C1 AC8 `private list and figures`: hand-off reachable with `--no-private-list` (the check-only stop removed).
- C2 AC8: the unknown-project message echoes the slug; the alt message echoes the source unredacted.
- C3 AC9 `hand-off never merges`: the branch created from `HEAD` instead of `origin/main`; the photo folder staged as a directory; `--force` added to the push; the branch-size check removed.
- W4 AC3 `private path fails clearly`: the "Privacy first" section removed from the skill.
- W5 AC2: a symbolic-link post file accepted; unreadable file printed as a raw error.
- W6 AC4 `missing alt fails clearly`: reference-style and `<img>` images skipped; lowercase `todo` accepted; whitespace alt accepted.
- W7 AC4: the local-path Markdown image accepted without an `image-source` failure; separately (`documented screenshot builds`, real `next build`) the manifest variants no longer recognised as `<Photo>` sources.
- W8 AC8: file names left out of the private-list scan; binary files decoded as Latin-1 only.
- W9 AC8: the currency pattern cut back to the earlier codes and symbols.
- W10 AC9: the pull request link dropped from the output.
- W11 AC1, AC7: the Photos step's "skip" wording removed; the "keep a supplied date and projectSlug" sentence removed; a failed build ignored on a non-dry run. The untracked-original check and the `gh` shim on `PATH` have no plant: the first inspects the whole checkout after the photo command, the second changes only the test harness.
- W12 AC3, AC6: denylist rule and schema categories hard-coded in the script.
- W13 AC10: navigation compared only for 200 responses (the 404 page count assertion fails).

Final-pass plants (each fails its test on the broken code, then restored; logs `plant3-<id>.log`):

- D1 AC8: the image-metadata message echoes the checker's own text. D2: the post is named by its path. D3: a failed fetch echoes the remote URL. D4: files are named by their paths.
- H1 AC9: the post-build hash re-check removed (a build that rewrites the draft is published). H2: the blob comparison removed (a clean filter changes the staged bytes). H3: the commit's file-list check removed (a hook adds a file).
- G1 AC9: the base taken from the local `origin/main` instead of the fetched commit. G2: `push.followTags` left on and `--no-follow-tags` removed.
- M1 AC5: the manifest accepts any listed file, not only `.webp`. M2: a missing listed variant ignored.
- N1 AC3: a NUL byte in the draft accepted. N2: invalid UTF-8 accepted.
- L1 AC2: a dangling photo-folder link treated as absent. L2: the manifest opened before its type is checked.
- U1 AC4: the last definition of a reference label used. U2: duplicate or spread image properties accepted. U3: `todo` matched only at the start.
- X1 to X4 AC8: `million`, `RUB`, suffix symbols and the `US$` prefix removed from the currency pattern.

The untracked, ignored and renamed original check uses a detector shown to see an ignored, renamed copy, so it has no plant.
