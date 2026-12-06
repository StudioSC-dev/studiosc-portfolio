PRV-12
# Case-study template

**Planned:** Sonnet, L, wave 3

- **Goal:** Case studies are free-form pages with no structured place for the lead screenshot, Runs on, the credit
  line or the two of us. Give every case study the drawn template, built from its existing file, with schema checks
  that fail the build on bad screenshot data.
- **Depends on:** PRV-5 (`ChristineLine`, credit line), PRV-8 (the people's photo variants).
- **Follows `pages-case-*` exactly** (drawn with Tally & Trace), at both widths. The board's sections map to the
  case files' existing sections. Use the existing MDX for mapped case prose wherever it matches the reference. On
  Tally & Trace, use board copy and board entries where they differ, including the title and Features list.
  Render the contact call at 1440 and omit it at 390, as drawn. Map Project Overview to Why we built it, The Build and The Break to the contributor panels, Features to What it does, and Tech Stack to Stack. Each available contributor panel includes its photo variant or stand-in and its More about link. AC4 and AC5 define the writing and project navigation sections.
- **Missing data:** show Open and Code on GitHub only when their corresponding URL exists. Use `Planned Features`
  as the source for What it does on Fitness Rival. Render the available case sections and contributor panels from
  the existing MDX. Use `Not specified` for Runs on where the project has no documented deployment. Record
  undrawn layouts for QA.
- **Files:** may touch only `app/work/[slug]/page.tsx`, `components/case/`, `types/index.ts`, the project schema
  and loader files PRV-3 added, the frontmatter of `content/projects/` (the new `runsOn`, `lead` and `screenshots`
  fields only), `e2e/fixtures/` (the bad-screenshot fixtures), `e2e/case-template.spec.ts`, `perf-baseline.json`,
  and `docs/boards/sections.json`, `docs/boards/merged.json`.
- **Perf baseline:** after the change, record the measured per-route first-load JavaScript values in
  `perf-baseline.json` under `current`, update `measured_sha`, and preserve `original` (PRV-1's rule).
- **Content:** the project schema (PRV-3's) gains `runsOn` (1 to 3 items) for the Runs on fact, `lead` (`src`,
  `width`, `height`, `alt`) and `screenshots` (up to three, each `src`, `width`, `height`, `alt` and `caption`).
  A bad or missing numeric value fails the build, naming the file. Until PRV-13 merges, the T&T case shows its
  existing screenshots in the board's frames; the T&T screenshot rows in `sections.json` are PRV-13's, and
  PRV-12's rows cover the rest of the page. A case with no screenshots omits the lead frame and the Screenshots
  section; no board draws that state, so the PR notes it and QA decides (PRV-22).
- "← BACK TO WORK" and the old tag list are dropped. Mermaid diagrams in a case body still render.
- **AC:**
  1. At 1440 and 390, Tally & Trace follows the board's section order, headings and copy under the source rule above. The contact call appears at 1440 with its action linking to `/contact` and is absent at 390. On the other three cases, verify that available mapped sections use their own MDX, including Planned Features on Fitness Rival. T: `case-template.spec.ts › sections as drawn`.
  2. On all four cases, verify the Case study label, h1, description, credit line, Status, Started, Stack and Runs on. The Every project link targets `/work`. Open and Code on GitHub each use their corresponding source URL when supplied and are absent otherwise. Runs on shows the documented deployment or `Not specified` when none is documented. T: `case-template.spec.ts › header facts`.
  3. Tally & Trace displays its existing lead image and three captioned gallery images. Central Command retains its three existing screenshots across the template's image sections. Fixtures with one or two gallery entries display exactly the supplied entries. A fixture with no screenshot data builds and omits both image sections. T: `case-template.spec.ts › screenshot slots`. A production build fails and names the project file for each fixture with a missing required lead or gallery field, a width or height that is not a positive integer, more than three gallery entries, or a supplied `runsOn` list outside one to three items. T: `case-template.spec.ts › invalid case frontmatter`.
  4. Show up to three matching work posts, newest first, with each post's date and linked title. Exercise `technical` before PRV-14 and `work` after migration. Exclude other projects' posts and posts outside the work category. A project with zero matches displays no post rows. "All n posts" counts every match and links to `/blog/work?project=<slug>`. T: `case-template.spec.ts › writing about the project`.
  5. Previous and next follow the board's Every project order before and after PRV-11: Tally & Trace, Central Command, Portfolio, Fitness Rival. Both links wrap at the ends. Assert both destinations on all four cases. T: `case-template.spec.ts › project nav`.
  6. Render a case through the normal case route using an inline MDX fixture with a Mermaid block. Assert that its diagram SVG appears and that no Mermaid error is reported. T: `case-template.spec.ts › diagrams render`.
  7. The credit line links Seth to `/seth` and Christine to `/christine`. In each rendered contributor panel, More about Seth targets `/seth` and More about Christine targets `/christine`. T: `case-template.spec.ts › credit links the people`.
  8. The diff against the PR base touches only the paths in this ticket's Files scope bullet. Any other path fails.
     Every URL in `e2e/fixtures/urls.json` at the PR base keeps its status (a 308 still leads to a 200) and its
     shared navigation links, except the "← BACK TO WORK" link and the old tag list, which are dropped; routes that
     later tickets build may still answer 404. Run the live diff and route comparisons only for the PRV-12 work
     audit, using its actual PR base and head. Compare changed project files with the base and fail if any MDX body
     or any frontmatter field outside `runsOn`, `lead` and `screenshots` changes. The old back-link label and tag
     list are absent on case pages. In routine suite runs, exercise the allowlist and protected-content checks
     with inline fixtures. T: `case-template.spec.ts › changes stay within PRV-12 scope`.
  9. The rows this ticket builds (every case-page row except the T&T screenshot rows, which are PRV-13's) are
     marked `built` in `docs/boards/sections.json`, `PRV-12` is added to `docs/boards/merged.json`, and PRV-22's
     fidelity suite (`e2e/fidelity.spec.ts`) passes for those rows at 1440 and 390 in light and dark, including the
     applicable owner-accepted deviations. Fidelity covers the visual look only: layout, spacing, type, colour,
     copy, image frames, section order, visible motion and both themes. It does not cover demo behaviour or exact
     easing. A width that no board draws is skipped and listed in the PR for QA. During the PRV-12 work audit, compare both board manifests with the actual PR base. In `sections.json`, the only changes are the transitions to `built` for the rows assigned to PRV-12. In `merged.json`, the only change is the addition of `PRV-12`. T: `case-template.spec.ts › PRV-12
     fidelity rows`.
  10. The remeasured `current` values for the budget routes this ticket changes are recorded in
      `perf-baseline.json` with `measured_sha` updated and `original` preserved. They bind to the PR under the
      inherited budget guard. During the PRV-12 work audit, the committed `current` entries for the affected budget
      routes match exactly the byte totals captured by the PRV-1 measurement at `measured_sha`. T:
      `guards.spec.ts › JS within baseline` (inherited cap and provenance) and `case-template.spec.ts › recorded JS
      matches measurements`.

## Merge notes

- PRV-10 merges first. Its `da6602a` (the lazy-image fix in `scripts/boards/capture.ts`) is not on this branch or on `main`. PRV-12 then merges `main`, drops its uncommitted local copy of that change, and reruns its fidelity rows (`case-template.spec.ts › PRV-12 fidelity rows`) on a clean head, with visitor loading unchanged.
- PRV-14 merges first. The post-fixture test (`writing about the project`) must pass against PRV-14's real `lib/posts-schema.ts` on the merged head. Until then it reads the schema if present and assumes `technical` and `non-technical` otherwise.
- The PRV-3 check `content-model.spec.ts › status words from the set` was amended: a case page's status word is the set's label or its plate wording, because the board's case plate shows the plate wording ("In QA with Christine").

## Known gaps

- Remote screenshots: the offline Cloudinary stub cannot prove that a remote asset exists. The deployed preview checks remote assets, not this suite.
- The exact JS record (`perf-baseline.json`) is verified independently by CI's `recorded JS matches measurements` on the PR range.
- Layouts the boards do not draw: no screenshots, a one-panel Who frame, gallery grids with one or two entries, projects with zero posts, and intro or extra sections on cases other than Tally & Trace.
- Swatch colours are defined only for Tally & Trace and Central Command. Portfolio's `runsOn: Vercel` comes from the repo's CLAUDE.md.
- The body's "Screenshots" section is always dropped. The contact call is `hidden md:block` at 390.
- `generateMetadata` still says "Tally And Trace".
- Follow-up: `ChristineLine` and `components/work/RelatedPosts.tsx` are unused and were not deleted here.
- The schema docs in CLAUDE.md are not updated.
- Only six of the 24 invalid frontmatter fixtures are built for real; the loader covers all 24.
- Proposed deviation, awaiting owner signature: none new.

## Amendment (orchestrator, 2026-12-05)

- **Merge:** `main` at `8467e44` (PRV-10 and the work merged before it) is merged into this branch. The PRV-5 and
  PRV-8 conflicts take `main`'s side, `merged.json` is `main`'s list plus `PRV-12`, and `perf-baseline.json` is
  `main`'s, unchanged by this ticket. The uncommitted local copy of PRV-10's lazy-image fix is dropped, as the
  Merge notes say.
- **Photos:** PRV-10's photos are local files under `/img/`, which the Cloudinary image loader refuses. The Who
  panel's photos and a case's local-photo screenshots are now resolved on the server through PRV-10's
  `photoProps()` (`lib/image-loader.ts`) and rendered as next/image's own `<img>` markup. A priority lead is
  preloaded with React's `preload()`. Cloudinary sources and a case's own WebP files stay on next/image. Both files
  are in `components/case/`.
- **D18b (owner-signed, 2026-12-05):** the T&T posts panel follows the real posts. It shows the three newest and
  "All N posts" counts every one, while the board draws nine posts and three rows. The owner extended D18 to this
  panel. D18's `rows` kind cannot express a list that drops board rows, so the harness gains one narrow kind,
  `rows-capped`. It requires the same row count as the board and compares each row with the board's row at its
  place, except for its own text. The count may change only its number, and the content check (`cappedContent`)
  ties the rows and N to the content. The legend in `docs/boards/deviations.md` explains the kind.
  For this purpose only, the Files scope gains `scripts/boards/compare.ts` (the `rows-capped` kind),
  `e2e/fidelity-harness.spec.ts` (its tests) and `docs/boards/deviations.md` (the legend entry and the D18b row).
  `case-template.spec.ts › changes stay within PRV-12 scope` allows these paths and checks that `deviations.md`
  changes no row and adds only D18b. `case-template.spec.ts › PRV-12 fidelity rows` also checks the panel's
  rows and count against the content.
  Sol's audit found `rows-capped` looser than that. The fixes need what a row's container and a key's text style
  look like, which the page measures only in `scripts/boards/inpage.js` and `scripts/boards/model.ts`. They join
  the scope for this alone, as added check-only measures. The recheck adds one argument in `scripts/boards/check.ts` (the theme colours the
  reference recorded, so a row's rule is held in its recorded colour). `capture.ts` stays out.
- **AC10 does not apply:** this ticket adds 0 bytes of first-load JS. Every budget route measures exactly what
  `main` measures, so no `current` value changes, and `current` may only go down.
- **Known gap:** a case whose lead is a local photo renders it on the server with a priority preload. The page's
  RSC payload then carries that preload hint, so a link prefetch could load the photo early. No case uses a local
  photo lead today.
