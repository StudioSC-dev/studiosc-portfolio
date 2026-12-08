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
- **Depends on:** nothing merged-pending. Start from main (99f25c6). This ticket merges before PRV-11 and does not
  edit `e2e/fixtures/perf-baseline.json` (orchestrator decision, 2026-12-08). On 99f25c6 a baseline edit could not
  pass anyway: a PR that edits it must record every route exactly and raise none, and `/` and `/about` measure
  227,797 B there, above their recorded 227,478 B (PRV-23's CountClicks, out of scope). PRV-11 lands after this
  ticket and records the lowered blog figure itself (about 235,164 B on PRV-11's tree, measured on de5a490 with
  this fix applied), so its one-off `recordCeiling` exception has nothing left to cover. Removing that exception is
  PRV-11's concern, not this ticket's.
- **Scope:**
  - **Files:** `app/blog/[slug]/layout.tsx` (new: a layout that renders its children unchanged and imports
    `components/gallery/Gallery.tsx`, so the Gallery's client code lives in the layout's chunk),
    `e2e/image-chunk.spec.ts` (new: the scenarios below), `scripts/compare-builds.ts` (new: AC5's two-build
    comparison) and `docs/tickets/PRV-45.md`. Nothing else, and `e2e/fixtures/perf-baseline.json` is not touched.
  - No change to `app/blog/[slug]/page.tsx`, `app/work/[slug]/page.tsx`, any component, `next.config.ts`, the image
    loaders, the perf helpers, the budgets' rules or any other test. No threshold is loosened.
  - The home and work-list pages (`/`, `/work`) have their own shared chunk holding next/image,
    `static/chunks/2os99o4qt-rby.js`, as they did before PRV-16 (it is in the 234,670 B baseline). It is not this
    ticket's duplicate and stays as it is.
  - A page segment's own chunks are those its manifest entry lists beyond every layout's (the root layout and any
    nested one, such as the new post layout). The checks read module ids from the chunks' Turbopack registrations,
    where one factory may be registered under several consecutive ids; every id counts.
- **AC:**
  1. **One shared chunk.** In the production build, across `/blog/[slug]`'s and `/work/[slug]`'s page segments' own
     chunks, exactly one file defines `next/image`'s client component (`next/dist/client/image-component.js`), and
     both segments list it. Every module both segments load is defined exactly once across those chunks, in that
     same file. No layout chunk between the root and either page defines `next/image`. T: `image-chunk.spec.ts ›
     the post and case-study pages share one chunk`; the id decoding, `image-chunk.spec.ts › the chunk parser reads
     every id a factory registers` (a synthetic packed registration, `[null, 5500, 92536, factory]`, yields both
     ids).
  2. **Visitors load it once.** For each of `/blog` and `/blog/tallyandtrace-performance`, separately: after a
     navigation that returns 200, every completed same-origin request for a `/_next/static/chunks/*.js` file that
     succeeded by the first network idle is inspected, whatever its resource type. The files among them that
     define `next/image`'s client component are exactly two: AC1's shared file and the home and work-list file,
     which both `/` and `/work` name in their manifests. T: `image-chunk.spec.ts › a post or the writing list loads
     the shared chunk once`; the list file is the one main shipped before this ticket, `image-chunk.spec.ts › the
     home and work list keep their chunk` (own PR only).
  3. **Rejects the PRV-16 duplicate.** On a clean production build of 99f25c6 with only `image-chunk.spec.ts` added,
     AC1 fails because its manifest assertion finds two distinct files defining `next/image` in the two pages' own
     chunks, naming both. AC2 fails on each route, after navigations that returned 200, because the browser loaded
     both of those files, naming both. The same tests pass on this branch's head. T: manual plant check (Notes).
  4. **The bytes drop, and no other route's do.** Measured on this PR's head against its base, 99f25c6:
     `/blog` and `/blog/tallyandtrace-performance` are at most 236,000 B (241,483 B on the base), and `/`, `/work`,
     `/work/tallyandtrace` and `/about` measure exactly what they measure on the base. `perf-baseline.json` is
     unchanged, and the existing budget checks still pass. T: `image-chunk.spec.ts › the blog routes drop and no
     other route moves` (own PR only; base figures pinned from a 99f25c6 build, and the test fails if the PR base
     is another commit), `people.spec.ts › JS baseline records measured bytes` and `guards.spec.ts › JS within
     baseline` (PR mode, `-g`).
  5. **Visitors see the same pages.** Every prerendered page's HTML is the same as on 99f25c6 once `<script>`
     elements and script preload links are removed: the same images, markup, `src`, `srcset` and `sizes`. The
     build's app routes and prerendered routes are unchanged. The gallery still works, a missing slug is still a
     404, and a post reached by a client-side link hydrates. T: manual, `npx tsx scripts/compare-builds.ts
     <99f25c6-tree> <head-tree>` on two clean production builds (Notes), which drops only links whose `rel` is
     exactly `preload` and whose `as` is `script`, so a changed script prefetch is reported (`image-chunk.spec.ts ›
     the build comparison drops only script preloads`); `photos.spec.ts › gallery as drawn` and
     `writing.spec.ts › post as drawn` (`-g`); `image-chunk.spec.ts › a post reached by a link hydrates its gallery`
     (from `/blog` through the Life view to `/blog/first-marathon` without a full page load, then the gallery's
     next and thumbnail buttons move its counter).
  6. **Nothing else changes.** Between the pinned PR base and the committed head, the diff is exactly the four files
     above, each added (`A`), and `perf-baseline.json` is unchanged. T: `image-chunk.spec.ts › the PR changes only
     the ticket's files` (own PR only).
- **Notes:**
  - Sol's ticket audit, round 1, finding 1 (the byte target not binding the post-rebase build) is moot: there is no
    rebase or baseline edit in this ticket, and AC4 binds the head that merges.
  - **Plant (AC3), recorded 2026-12-08** against the spec at 48c86e8. The 99f25c6 tree is `git archive 99f25c6`
    with only `e2e/image-chunk.spec.ts` copied in and `.next` removed; the run builds it from clean. Command, in
    that tree: `CI=true E2E_PORT=4945 npx playwright test e2e/image-chunk.spec.ts --project=chromium --workers=1
    --retries=0 -g "share one chunk|shared chunk once|chunk parser"`. Result: 1 passed (the parser), 2 failed.
    AC1: "files in the two pages' own chunks defining next/image", received `static/chunks/2zmwnxhqjyt2r.js` and
    `static/chunks/3gupjnjizye0p.js`. AC2: "/blog: one copy for the post and case-study pages" and
    "/blog/tallyandtrace-performance: one copy for the post and case-study pages", each receiving the same two
    files. No status assertion failed, so both navigations returned 200. On the head (48c86e8, clean build, PR mode
    against 99f25c6), the whole spec passes: 7 passed.
  - **Build comparison (AC5), recorded 2026-12-08:** `npx tsx scripts/compare-builds.ts <99f25c6-tree>
    <head-tree>` on those two clean builds printed "39 of 39 pages equal; 40 prerendered routes" and "builds
    match", exit 0. As a control, the same command against a PRV-11 build (de5a490) reports differing routes and
    markup, exit 1.
