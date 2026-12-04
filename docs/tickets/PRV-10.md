PRV-10
# /seth and /christine

**Planned:** Sonnet, L, wave 3

- **Goal:** Recruiters and visitors who want to know who is behind the work get a short two-person panel and two
  PDF resumes. Give each of us a full profile page, with a photo gallery and client work, that replaces the PDFs
  and fills the nav's missing Seth and Christine links.
- **Depends on:** PRV-4, PRV-8. **BIS details (from the owner's current CV, 2026-11-30):** role Lead Engineer and Solutions Architect; "White-label membership, points, and coupon platform for karaoke chains (Next.js, Prisma, MySQL, Upstash Redis). Led a transactional legacy-member migration and built metrics and usage-history APIs." No public link; CV level only. Use stand-in photos and descriptive captions until the owner provides the gallery photos and captions.
- **Scope:**
  - **Files:** may touch only `app/seth/`, `app/christine/`, `content/people.ts`, `components/gallery/`,
    `components/profile/`, the shared primary nav list in `components/layout/nav.ts` (PRV-4 moved it there from `components/layout/Header.tsx`; both menus read it), the photo variants for both galleries
    under `public/`, the removal of `public/resumes/`, the redirects in `next.config.*`, `e2e/fixtures/urls.json`,
    only the lines in `app/`, `components/`, `content/`, `lib/` and `public/` that mention Pouch or `pouchph.com`,
    PRV-8's generated image-variant manifest (only the entries for the two profile galleries), `e2e/chrome.spec.ts`
    (only the expected desktop and phone nav lists, to include Seth and Christine), `e2e/guards.spec.ts` (only the
    URL-inventory expectation, to account for the two new profiles, keeping the existing navigation and URL checks),
    `e2e/profiles.spec.ts`, and `docs/boards/sections.json`, `docs/boards/merged.json`.
  - `app/seth/page.tsx` and `app/christine/page.tsx`, from the profile fields added to `content/people.ts`, all
    board copy: Selected work (Seth's Tally & Trace item links the 18 November reconciliation post), Client
    work (Seth only), Highlights, the earlier-roles line, education, Skills, the photo gallery, the photo with
    Holly, and the closing line.
  - **Client work (owner, 2026-11-20):** Pouch is removed and replaced by "BIS Karaoke", whose details come from
    the owner. Every reference to Pouch and to pouchph.com leaves the site's source and content.
  - **Skills (owner, 2026-11-20):** both people's skill groups widen to cover recent work, as the designer's
    updated boards word them. The board copy is the source; nothing is added beyond it.
  - **Photo gallery (owner, 2026-11-20):** a mini gallery with its carousel on `/seth` and `/christine`, at both
    widths, placed and styled as the updated profile boards draw it. It uses the shared Gallery component, which
    this ticket builds first as `components/gallery/Gallery.tsx` (one active photo with its caption and "n / N",
    previous and next that wrap, thumbnails that pick a photo, a 200 ms crossfade, instant under reduced motion),
    to the look `pages-post-life-*` draws; PRV-16 registers the same component for posts. Run gallery photos, including stand-ins, through PRV-8's variants script. Use the owner's captions when supplied.
  - "The full history is in the CV." in Highlights always shows, linking to that profile's own `/cv/` route as the board draws it, even before the CV is ready (owner, 2026-11-26: "Always show it"; the link may 404 until PRV-19). Download CV shows only when the CV is ready.
  - The nav gains Seth and Christine (PRV-4's list). Both routes join `urls.json`.
  - **Fidelity references:** the desktop profile boards, and the designer's 390 profile boards (PRV-22's page
    boards), light and dark through their toggles. PRV-10's ui-verify waits for the 390 boards.
  - `public/resumes/*.pdf` is removed, and its two URLs 308 to the person pages (default, §6 Q4).
- **AC:**
  1. Each page answers 200 with one h1 (the name), the role, fact line, pitch, Open to, Email, LinkedIn and
     GitHub. At both widths, Email, LinkedIn and GitHub are links whose destinations match that person's board, including the `mailto:` address for Email. T: `profiles.spec.ts › header`.
  2. Selected work lists the three real projects with status words and start date, each linking to its
     case study. Seth's rows each show a stack; Christine's rows draw a stack only on Portfolio ("Tested with"),
     as her board does. On Seth's page, the Tally & Trace item also links to
     `/blog/tallyandtrace-statement-reconciliation` at both widths. T: `profiles.spec.ts › selected work`.
  3. Seth's Client work lists Space Reserve, PSJ, Entame Choice and the BIS Karaoke project in board order, with
     headings as drawn and with role and stack. The BIS Karaoke entry links to the owner-supplied public URL when
     supplied and appears as plain text otherwise. There are no status tags.
     Christine's page has no Client work. No file under `app/`, `components/`, `content/`, `lib/` or `public/`
     mentions Pouch or `pouchph.com`. T: `profiles.spec.ts › client work`.
  4. Highlights (three rows each), the earlier-roles line, education and the skill groups match the board. T: `profiles.spec.ts ›
     record and skills`.
  5. The Holly photo and caption, and a link to the other person's page, close each page. T: `profiles.spec.ts › closing`.
  6. Each page shows its gallery at 1440 and 390 using the supplied photos and captions or the stand-in photos and captions specified in scope. In each gallery, Next wraps from the last photo to
     the first, Previous wraps from the first to the last, and each thumbnail selects its photo. Each selection
     updates the active photo, caption and "n / N" counter. The photo crossfades over 200 ms with normal motion and
     changes instantly under reduced motion.
     Each photo is a committed variant with width, height and alt text. Verify that both profile routes render their gallery through `components/gallery/Gallery.tsx`. At both widths, verify that Next and Previous move exactly one photo in board order from every position, including the wrap points. T: `profiles.spec.ts › profile gallery`.
  7. In the desktop navigation and the open phone menu, Seth links to `/seth` and Christine links to `/christine`. On each profile route, only its matching nav link has `aria-current="page"`. T: `profiles.spec.ts › nav`.
  8. The two tracked PDFs under `public/resumes/` are removed. `/resumes/seth-cv.pdf` returns 308 to `/seth` and
     `/resumes/christine-cv.pdf` returns 308 to `/christine`. With both CVs unready, both profiles hide Download CV, and each profile's only `/cv/` link is the Highlights line "The full history is in the CV.", which always shows and points to its own `/cv/` route. Run fixtures with Seth alone ready, Christine alone ready, and both ready. In each fixture, every ready profile shows both links to its own configured `/cv/` PDF. Every unready profile hides Download CV and keeps only the Highlights line's `/cv/` link. T: `profiles.spec.ts ›
     no stale CVs`.
  9. The PR-base diff stays within every path and line-level limit in the Files bullet. `e2e/fixtures/urls.json`
     retains its base entries and adds `/seth` and `/christine`. Each base URL retains its initial status and, for
     redirects, its destination, subject to the two legacy resume redirects in AC8. Routes reserved for later
     tickets may still return 404. The shared navigation retains every existing link and destination in relative
     order and adds only Seth and Christine. T: `profiles.spec.ts › changes
     stay within PRV-10 scope`.
  10. The rows this ticket builds (the `seth` and `christine` rows) are marked `built` in
      `docs/boards/sections.json`, `PRV-10` is added to `docs/boards/merged.json`, and PRV-22's fidelity suite
      (`e2e/fidelity.spec.ts`) passes for those rows at 1440 and 390 in light and dark, including the applicable
      owner-accepted deviations. Fidelity covers the visual look only: layout, spacing, type, colour, copy, image
      frames, section order, visible motion and both themes. It does not cover demo behaviour or exact easing. A
      width that no board draws is skipped and listed in the PR for QA. The same fidelity run checks the existing
      shared-header rows with PRV-4's navigation deviation expired. The named scenario fails if any required profile
      or shared-header check is missing or fails. T: `profiles.spec.ts › PRV-10 fidelity
      rows`.

## Known gaps

- CV line amended 2026-11-26 after the PRV-27 diff audit (sol#3): the owner ruled the Highlights CV line always shows ("Always show it"), overriding the earlier show-when-ready rule for that line only. D5 is unchanged, so the Highlights references keep the link. Not re-audited.
- Scope amended 2026-11-26 after the PRV-4 diff audit (sol#4): the editable nav list is `components/layout/nav.ts`, where PRV-4 put the list both menus share. Not re-audited; the change only renames the permitted file.
- Scope note (orchestrator decision, 2026-11-30): `scripts/boards/capture.ts` `load()` is changed, a necessary harness fix. It never scrolled, and waits for every image to be complete. Next images are lazy by default, and Chrome only fetches a lazy image within about 1250 to 2500 px of the viewport. At 390 the `/seth` gallery photos sit at about y=3974 and the closing Holly photo at about y=5525, so they never load and the 15 s wait times out. Diagnostic of lazy images still incomplete 1.5 s after load, built from this branch: 1440: `/seth`, `/christine`, `/about`, `/` none. 390: `/christine`, `/about`, `/` none; `/seth` 4 of 10 (page height 6440). The fix scrolls each incomplete lazy image into range and returns to the top, and does nothing when none is incomplete. Boards also go through `load()`, but their images carry no loading attribute, so they never trigger it. Product code stays lazy.
- PRV-30 dependency (orchestrator decision, 2026-11-30): PRV-10 cannot go green until PRV-30's references exist. Adding `PRV-10` to `merged.json` expires D9, and that changes the reference key for every row measured against the range boards (`range-light-desktop`, `range-dark-desktop`, `range-phone`), not only the header. In the full PR-mode run at 55cb422 the rows reporting `got missing from spec.json (run boards:regen)` were `chrome/header`, `chrome/footer`, `home/people` and `home/opener`; `home/range` and `home/plate-dashboards` (already inherited failures) fail the same way. Examples: `chrome/header [default, 1440, light] reference: expected range-light-desktop.dc.html light/default+pre-D13+D14+D5, got missing from spec.json (run boards:regen)`, `home/people [default, 1440, light] reference: expected range-light-desktop.dc.html light/default+pre-D13+D14+D5, got missing from spec.json (run boards:regen)`. The scenarios that fail on it: `fidelity.spec.ts › built rows match the boards`, `chrome.spec.ts › PRV-4 fidelity rows`, `design-tokens.spec.ts › red hat files match the boards' pins`, `people.spec.ts › PRV-8 fidelity rows`, `range.spec.ts › PRV-5 fidelity rows` and `profiles.spec.ts › PRV-10 fidelity rows`. At 36a21fb the same PR env gives only the two inherited failures (`fidelity.spec.ts › built rows match the boards` and `range.spec.ts › small client, LCP holds`). PRV-10 must merge after PRV-30, then merge main and rerun the full suite. `docs/boards/ref/` and `spec.json` are not regenerated here.
- The gallery's arrows and thumbnails deliberately reproduce the board's unstyled-button defaults: the arrows keep the browser's button font (`font: revert`, Arial 13.333 px) and the thumbnails keep black button text (`text-black`), because the board draws them with no font or colour set and the board wins.
- Reference determinism issue (for the follow-up ticket on regeneration races): the gallery motion lines of both `seth/photos` and `christine/photos` are timing-dependent references. `seth/photos` motion lines fail in states where Next is clicked two or three times in a row, and the board's own recorded values are mid-flight samples that differ between themes. After the copy, geometry, spacing and colour fixes, the same lines remained in two later runs: `[gallery-4, 1440, dark] motion frame:0 fade-out duration: expected 43.9ms, got 200ms`, `motion image:0 direction: expected transition:opacity fade-out, got transition:opacity fade-in`, `motion image:1 transition:opacity: expected fade-in 200ms, got does not run`, `motion frame:0 transition:opacity: expected no motion, got fade-out 81.8ms`; `[gallery-3, 390, light] motion image:1 transition:opacity: expected fade-out 115.2ms, got does not run`, `motion image:2 transition:opacity: expected fade-in 200ms, got does not run`, and two `motion frame:0 transition:opacity: expected no motion` lines (got fade-in 200ms and fade-out 81.7ms). `[gallery-4, 1440, light]` showed two lines in one run (`fade-out duration: expected 200ms, got 115.3ms` and `expected 81.5ms, got 200ms`) and none in another, and `christine/photos` with the same structure passes. The same board gives 43.9 ms in dark and 81.5 ms in light for the same step, so the reference is timing-dependent, and the product is not changed for them. Expected failures until the regeneration-race ticket.
- Gallery motion, later evidence: in the full run `christine/photos` also reported motion lines in `[gallery-3, 1440, light]` (`frame:0 fade-out duration: expected 81.7ms, got 115ms`) and `[gallery-3, 390, light]` (`frame:0 transition:opacity: expected fade-in 200ms, got does not run`, `expected fade-out 81.7ms, got does not run`, and `image:1`/`image:2` `expected no motion, got fade-out 115.3ms` and `fade-in 200ms`), although it passed in three earlier runs. The gallery itself did not change between runs, so the references are the unstable side.
- The profile scenarios set a 180 s timeout each (`chromiumOnly` in `e2e/profiles.spec.ts`). `profiles.spec.ts › header` timed out at the default 30 s waiting for network idle in the full run on a shared, loaded host and passed in isolation in about two minutes for the whole file. The longer limit is for host load, not product slowness.
- Open regression, fix in PRV-10's post-PRV-30 round: `guards.spec.ts › marathon post embeds as links` fails in webkit only, with one console error, `uncaught: /localhost:3618/seth?_rsc=gw2EwnpBJncVtjEj due to access control checks.` It reproduced in the full run and in 3 of 3 repeats at head (head 55cb422 for the full run, 6bbcc17 for the repeats) and never at 36a21fb, where the same test passes. The server side is fine: `/seth?_rsc=...` returns 200 with `text/x-component`, and `/christine`, `/work` and `/about` return the same headers, yet only `/seth` raises the error. Cause not yet found; the diagnostic run was stopped for the slot. Prefetch must not be disabled to hide it.
- WebKit regression, cause found (2026-12-03, after merging main at 9804df4). The test visits the marathon post at 390 first (`Object.entries` puts the integer key `390` before `1440`). At 390 the desktop nav is hidden, so only `/` and `/blog` are prefetched. It then resizes to 1440 and calls `goto` at once. The resize makes the desktop nav links visible, and Next 16.2.9's segment-cache scheduler queues their prefetches. It runs at most 4 default-priority prefetches at a time (`hasNetworkBandwidth` in `next/dist/client/components/segment-cache/scheduler.js`; its own TODO says it does not yet check for an in-progress navigation). The navigation cancels the first four (`/contact`, `/about`, `/work`, `/christine`: "Load request cancelled", silent). Each cancellation frees a slot, so the scheduler starts the fifth (`/seth`) while the document unloads. WebKit refuses that fetch and logs "Fetch API cannot load … due to access control checks.", which Playwright reports as a page error. Before PRV-10 the same burst holds three links, so it fits in four slots and nothing starts during unload. The same error appears on main with no PRV-10 code: at 9804df4, `/work` at 390, then a resize to 1440 and an immediate `goto`, logs `uncaught: /localhost:3161/work?_rsc=U-hHzRjiHNQcJKEt due to access control checks.` in 3 of 3 runs, because that page queues more than four links. Counts for `marathon post embeds as links` (webkit, 3 repeats each, the same build served for every repeat): head f14af19, 3 of 3 fail with the `/seth` error; base 9804df4, 0 of 3. This is a Next.js scheduler and WebKit interaction, not PRV-10 code. Prefetch stays on, and no ignore entry is added; the decision is the owner's.

- WebKit regression fixed (2026-12-04): the `about:blank` step is in `bea4238`. Without it 6 of 6 runs of `marathon post embeds as links` fail in WebKit; with it 6 of 6 pass.
- Chromium `networkidle` stalls are an existing flake, not PRV-10. A page that is resized and navigated again sometimes keeps Next RSC prefetch requests pending, so `waitForLoadState("networkidle")` times out (a different profile scenario each run: `header`, `selected work`, `nav`, `client work`). The server answers 90 concurrent prefetches in under 0.1 s, so the requests hang in the browser. 400 loads of `/` and `/contact` at 1440 and 390 on one page stalled 4 times on main 5a2c9aa and 2 times on the PRV-10 head. No fix is made; prefetch stays on.
- `e2e/fidelity-harness.spec.ts › fragment sans stands for IBM Plex Sans` flakes on host load; it passes 2 of 2 at both main 9ab60ad and the PRV-10 head.

## Amendment (orchestrator, 2026-12-03)

- **WebKit marathon test.** `e2e/guards.spec.ts` may change in one test: in "marathon post embeds as links", the loop goes to `about:blank` before it changes the viewport for the next width, so the page that queued prefetches after the resize is left before the next navigation. Each page's console stays fully guarded, with no ignore list and no prefetch change. `e2e/profiles.spec.ts › changes stay within PRV-10 scope` allows exactly those added lines and nothing else in that test. This replaces the Files bullet's limit of the URL-inventory expectation for that one change. Reason: Known gaps, "WebKit regression, cause found".
- **AC2 wording.** The board wins: Christine's rows draw a stack only on Portfolio, so `profiles.spec.ts › selected work` requires a stack on Seth's rows only, and the board comparison holds her rows to what the board draws. AC2 above now says so.
