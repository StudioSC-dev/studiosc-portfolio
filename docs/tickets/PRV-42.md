# CI WebKit: ask Cloudinary for WebP, not JPEG XL

**Planned:** Opus, XS

- **Goal:** WebKit's Accept lists `image/jxl`, so Cloudinary's `f_auto` serves it JPEG XL. The WebKit build
  Playwright runs on CI (`ubuntu-24.04`) bundles libjxl 0.8.2 and decodes on one thread: PRV-12's Central Command
  lead at `w_3840` takes about 7 s to decode (0.12 s with libjxl 0.11) and blocks the page, so
  `chrome.spec.ts › nav and current page` times out on `/work/central-command` (PR #49). Have the suite's WebKit
  ask Cloudinary for its other formats, so CI decodes WebP as other browsers do.
- **Depends on:** nothing. Lands on main before PR #49 re-merges.
- **Scope:**
  - **Files:** may touch only `e2e/support/test.ts` (new: the suite's `test`), the `@playwright/test` import of
    each `e2e/*.spec.ts` (to take `test` from `./support/test`), `e2e/webkit-images.spec.ts` (new: AC2's
    scenarios) and `docs/tickets/PRV-42.md`. `docs/boards/merged.json` is not touched: it lists tickets that build
    a board row, and this one builds none.
  - One shared place: `e2e/support/test.ts` extends Playwright's `test` so every context the WebKit projects
    (`webkit`, `Mobile Safari`) open routes its `res.cloudinary.com` image requests with `image/jxl` dropped from
    Accept. That covers the `context` and `page` fixtures (Playwright's optional context reuse included) and the
    specs' own `browser.newContext()` and `browser.newPage()`. Every other header, request, origin and browser is
    left as it is. Config-level `extraHTTPHeaders` is not used: it would change Accept on documents and on every
    origin.
  - No check, timeout or retry changes.
- **AC:**
  1. On CI's WebKit build (Playwright's `webkit-ubuntu-24.04` revision 2248), `chrome.spec.ts -g "nav and current
     page"` 10 times at a stack of PRV-12's head (ffe9297) plus this fix passes 10 of 10, and the same stack
     without the fix fails at least once. T: manual, the same command (`--project=webkit --repeat-each=10`) at
     both stacks with `PLAYWRIGHT_BROWSERS_PATH` pointing at that build.
  2. In one document, a Cloudinary `f_auto` image and one of the site's own images each get a 2xx image
     response. On the WebKit projects the own image's Accept lists `image/jxl`, and the Cloudinary request's
     Accept has no `image/jxl` and keeps every other entry of that Accept in order; its response is not JPEG XL.
     On Chromium and Firefox both requests carry the same Accept. Every test file Playwright picks up under
     `e2e/` takes `test` from `e2e/support/test.ts` and imports no `test` (under any name), default or namespace
     from `@playwright/test`. T: `webkit-images.spec.ts › webkit asks cloudinary for webp` and `› every spec
     uses the suite's test`; plants: a nested spec and an aliased import each fail the second, and dropping the
     route or one more Accept entry each fail the first.
  3. Nothing else changes: the diff is the files in Scope, and in each existing spec only its
     `@playwright/test` import. T: manual, `git diff --stat origin/main` and `git diff -U0 origin/main --
     'e2e/*.spec.ts'` list only those.
- **Known gaps:**
  - Any route turns WebKit's resource cache off for the routed context's pages (Playwright does this for every
    routed page), so the route reaches past Cloudinary in that one way. Of the 146 tests the WebKit projects run
    (954 skip), 109 already route every page before it loads (`stubVercelInsights` and the like), so their pages
    had no cache before this change. The other 37 (`blog-columnar-pad`, `blog-rework`, `contact-form › still, no
    framer`, `content-model`, `design-tokens`, `homepage` and `navigation` specs) load at least one page with the
    cache on; none reloads, goes back or forward, or reads transfer sizes or timings. A full run of both WebKit
    projects without and with the route gave the same outcome for every one of the 1,100 tests outside this
    ticket's own spec.
  - With Playwright's optional context reuse (`PW_TEST_REUSE_CONTEXT`, not used on CI), the `context` fixture
    adds the route itself, since reuse does not go through `browser.newContext()`.
