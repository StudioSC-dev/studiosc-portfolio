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
    Accept. That covers the `context` and `page` fixtures and the specs' own `browser.newContext()` and
    `browser.newPage()`. Every other header, request, origin and browser is left as it is. Config-level
    `extraHTTPHeaders` is not used: it would change Accept on documents and on every origin.
  - No check, timeout or retry changes.
- **AC:**
  1. On CI's WebKit build (Playwright's `webkit-ubuntu-24.04` revision 2248), `chrome.spec.ts -g "nav and current
     page"` 10 times at a stack of PRV-12's head (ffe9297) plus this fix passes 10 of 10, and the same stack
     without the fix fails at least once. T: manual, the same command (`--project=webkit --repeat-each=10`) at
     both stacks with `PLAYWRIGHT_BROWSERS_PATH` pointing at that build.
  2. On the WebKit projects, Cloudinary image requests carry an Accept without `image/jxl` and get a non-JXL
     response, while the same page's other image requests keep WebKit's Accept. On Chromium and Firefox the
     Cloudinary and other image requests carry the same Accept. Every spec takes `test` from `./support/test`.
     T: `webkit-images.spec.ts › webkit asks cloudinary for webp` and `› every spec uses the suite's test`.
  3. Nothing else changes: the diff is the files in Scope, and in each existing spec only its
     `@playwright/test` import. T: manual, `git diff --stat origin/main` and `git diff -U0 origin/main --
     'e2e/*.spec.ts'` list only those.
