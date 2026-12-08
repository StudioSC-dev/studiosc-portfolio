# one next/image chunk for the post and case-study pages

**Planned:** Opus, S

- **Goal:** `/blog`'s first-load JS rose from 234,670 B to 241,483 B on main. Most of it (+6,528 B) came with PRV-16
  (4847731). Turbopack emits each page's client components as one chunk when they are small, and two pages share
  that chunk only when they use exactly the same client components. Before PRV-16, `/blog/[slug]` and `/work/[slug]`
  did (`next/link`, `next/image`'s client component and `components/blog/ClientComponents.tsx`), so they shared one
  chunk. PRV-16 added `components/gallery/Gallery.tsx` to the post page only. Since then each page gets its own copy
  of `next/link` and `next/image`'s client code, and a page linking to both loads both copies (`firstLoadJs` counts
  link prefetches up to the first network idle). Fix this at the source: the post page's client components match
  the case-study page's again, so both share one chunk. The post-only Gallery moves to a layout segment of its own.
  Visitors see the same pages.
- **Depends on:** PRV-11. It records `/blog` and `/blog/tallyandtrace-performance` at 241,168 B under a one-off
  ceiling (`recordCeiling` in `e2e/support/perf.ts`, allowed only in PRV-11's own PR). This ticket lowers those
  records again. The fix and its test can be built and checked on main as it stands. The baseline record can't:
  on 99f25c6, `/` and `/about` measure 227,797 B, above their recorded 227,478 B (PRV-23's CountClicks, out of
  scope). A PR that edits the baseline must record every route exactly and may not raise any of them. So the
  baseline commit is written after a rebase onto a main that holds PRV-11, and measured there. Once that lands,
  PRV-11's ceiling exception has nothing left to cover, and it is already inert outside PRV-11's own PR. Removing it
  is not in this ticket.
- **Scope:**
  - **Files:** `app/blog/[slug]/layout.tsx` (new: a layout that renders its children unchanged and imports
    `components/gallery/Gallery.tsx`, so the Gallery's client code lives in the layout's chunk),
    `e2e/image-chunk.spec.ts` (new: the scenarios below), `e2e/fixtures/perf-baseline.json` (`measured_sha` and
    `current` only, after the rebase onto PRV-11), and `docs/tickets/PRV-45.md`.
  - No change to `app/blog/[slug]/page.tsx`, `app/work/[slug]/page.tsx`, any component, `next.config.ts`, the image
    loaders, the perf helpers, the budgets' rules or any other test. No threshold is loosened, and no route's
    `current` goes up.
- **AC:**
  1. **One shared chunk.** In the production build, every client module that `/blog/[slug]`'s page segment and
     `/work/[slug]`'s page segment both load comes from a single chunk file that both segments list. In particular,
     `next/image`'s client component (`next/dist/client/image-component.js`) is in exactly one of each page's
     chunks, and it is the same file. T: `image-chunk.spec.ts › the post and case-study pages share one chunk`.
  2. **Visitors load it once.** On `/blog` and on `/blog/tallyandtrace-performance`, the scripts loaded by the first
     network idle include only one chunk from those two pages' own chunks that holds `next/image`'s client
     component. T: `image-chunk.spec.ts › a post or the writing list loads the shared chunk once`.
  3. **The test catches the duplicate.** Both AC1 and AC2 fail on 99f25c6, where the two pages hold separate copies,
     and pass on this branch. T: manual plant check, running `image-chunk.spec.ts` on a 99f25c6 tree with only the
     spec added (it fails on both tests), then on this branch's head (both pass).
  4. **The bytes drop, and no other route's do.** On main as it stands, `/blog` and `/blog/tallyandtrace-performance`
     go from 241,483 B to the measured figure, at most 236,000 B. `/`, `/work`, `/work/tallyandtrace` and `/about`
     measure the same bytes as on 99f25c6. After the rebase onto PRV-11, `e2e/fixtures/perf-baseline.json` records
     every route exactly as measured at the new `measured_sha`, and none is above the base's `current`.
     T: `people.spec.ts › JS baseline records measured bytes` and `guards.spec.ts › JS within baseline` (PR mode,
     `-g`); manual before/after measurement with `firstLoadJs`'s method on the six budget routes.
  5. **Visitors see the same pages.** Every prerendered page's HTML is the same as on 99f25c6 once `<script>`
     elements and script preload links are removed: the same images, markup, `src`, `srcset` and `sizes`. The route
     table `next build` prints is unchanged. T: manual, a script that strips those elements and compares every
     `.next/server/app/**/*.html` of the two builds (all equal), plus a diff of the two builds' route tables (no
     difference).
  6. **Nothing else changes.** The diff touches only the scoped files. T: manual, `git diff --stat origin/main`
     lists only them.
