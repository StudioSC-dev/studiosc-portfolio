PRV-9
# Holly

**Planned:** Sonnet, M, wave 3

- **Goal:** Home introduces the two of us but has nothing about Holly, who is the studio's personality, and a
  missing page is a dead end. Add Holly's section, the photo of the three of us and the "Holly ate this page" 404,
  so a visitor meets the whole team and a wrong URL ends on the joke.
- **Depends on:** PRV-4, PRV-8. The brief quotes board v14's Holly section and its script.
- **Scope:**
  - **Files:** may touch only `components/holly/`, `content/holly.ts` (the owner's copy constant),
    `components/home/RangeHome.tsx` (only the lines that mount Holly and the photo of the three of us),
    `app/not-found.tsx`, `e2e/navigation.spec.ts` (only to update PRV-4's `themed generic 404` scenario to expect
    `Holly ate this page`, keeping its HTTP 404, shared header and footer, active theme and return-to-home
    assertions), Holly's print variants under `public/` where PRV-8 has not already committed them,
    `e2e/holly.spec.ts`, and `docs/boards/sections.json`, `docs/boards/merged.json`.
  - Mount Holly and the group photo in `RangeHome`, served at `/preview/home` while the `rangeHome` flag is off.
    Use the shared route helper in `e2e/support/home.ts` for every Home scenario. The helper targets `/preview/home` while `rangeHome` is off. PRV-11 switches the new Home and the helper to `/`.
  - The section after "The two of us": the "And" bridge (`aria-hidden`), the pile of prints, Holly, "Chief
    Morale Officer", the owner's copy (one constant, so a variation is one edit), Breed, Age, the corgi drawing
    from the board (`aria-hidden`), the rates line, the treat button, and "Treats today: n" in a polite live
    region.
  - **The three of us:** directly after Holly's section, the wide photo of the three of us (PRV-8's variants)
    with its caption "Sprint planning. Holly abstained.", placed as on the designer's updated board.
  - **Age:** computed after mount, never on the server; the server renders an empty fixed-width slot. It is the
    whole days from 2023-07-31 to the visitor's local calendar date, both taken as `Date.UTC(y, m, d)`, ÷ 365.25,
    to 2 decimals. It has `title="Born 31 July 2023"` and no timer.
  - **The pile, as on board v14:** six prints in order (collar, chair, garden, nose, side-eye, upside-down),
    wrapping around.
    - The top print lies flat. The next two show behind it at 4° and −3°.
    - Next tucks the top print to the back (`tuck-a` or `tuck-b`, 300 ms). Back untucks the bottom print to the
      top (`untuck-a` or `untuck-b`, 300 ms).
    - Back and next buttons, and the "n / 6" counter in a polite live region.
    - With focus on the pile, the left and right arrow keys move it.
    - The prints beneath the top one are `aria-hidden`.
  - **Treats:** page state only. Each treat adds one to the count, tucks one print, and runs the rear wiggle
    (`wiggle-a` or `wiggle-b`, 360 ms) and ear twitch (`ears-a` or `ears-b`, 300 ms). Back, next and the arrow
    keys do not count as treats.
  - Holly's prints load lazily.
  - The "Holly ate this page" 404 (default, §6 Q1), with a link home.
- **AC:**
  1. The section follows "The two of us", in board v14's order and copy. The "And" bridge and the corgi drawing have `aria-hidden="true"`. The photo of the three of us, with its
     caption and alt text, comes directly after it. The group image uses a PRV-8 group-photo variant, including the supplied stand-in where applicable, and decodes successfully when scrolled into view. T: `holly.spec.ts › section and copy`.
  2. The server HTML contains an empty, fixed-width Age slot with `title="Born 31 July 2023"`. In both
     `Pacific/Kiritimati` and `Pacific/Pago_Pago`, mount at 2026-08-01 23:59 local and expect "3.00 years old".
     Advance the clock by 24 hours without reloading and expect "3.00 years old". Reload and expect "3.01 years
     old". T: `holly.spec.ts › age from the calendar date`.
  3. Next and the right arrow move the pile forward, and back and the left arrow move it back, wrapping from 6 to
     1 and from 1 to 6. The counter reads "n / 6" and the top print's alt text matches. The two prints behind
     compute rotations of 4° and −3°. The counter has `aria-live="polite"`. Only the top print is exposed to
     assistive technology. Arrow keys move the pile only while focus is within it. For positions 1 through 6, the top image uses the corresponding collar, chair, garden, nose, side-eye and upside-down print variant, in that order. Reach the pile's arrow-key focus target by pressing Tab from the preceding focusable element, then verify that Left and Right move the pile. T: `holly.spec.ts › pile moves`.
  4. Each treat adds one to the count and moves the pile forward one print. Back, next and the arrows leave the
     count unchanged. The count shows as "Treats today: n" in a region with `aria-live="polite"`. A reload resets the count to 0
     and the pile to print 1. T: `holly.spec.ts › treats count and move the
     pile`.
  5. Next computes a 300 ms `tuck-*` animation on the outgoing print, and back a 300 ms `untuck-*` on the incoming
     one. On each of two consecutive treat activations, the outgoing print runs a 300 ms `tuck-*`, the rear runs a 360 ms
     `wiggle-*`, and the ears run a 300 ms `ears-*`. When they finish, the top print is flat
     and the counter is final. Before interaction, the Home pile and corgi drawing run no animation. Back, next and both arrow keys leave the drawing still. Under reduced motion, back, next, both arrow keys and a treat change the print immediately, with no animation or transition on the pile or drawing. T: `holly.spec.ts › motion on action only`.
  6. Before scrolling near Holly, no Holly print is requested. After scrolling the pile into view, the top print
     loads successfully. Advancing through the pile loads each remaining print when it is shown. T: `holly.spec.ts › lazy prints`.
  7. An unknown URL returns HTTP 404 with the heading "Holly ate this page". In the 404 body, "Back to the home page" navigates to `/`, "Every project" links to `/work`, and "Writing" links to `/blog`. A destination owned by a later ticket may still return 404. T: `holly.spec.ts › holly 404`.
  8. The diff against the PR base touches only the paths in this ticket's Files scope bullet. Any other path fails.
     Every URL in `e2e/fixtures/urls.json` at the PR base keeps its status (a 308 still leads to a 200) and its
     shared navigation links, except that the unknown-URL page now shows the Holly 404; routes that later tickets
     build may still answer 404. Within `RangeHome.tsx`, the diff is only the imports and mount code for Holly and
     the group photo. In `sections.json`, only PRV-9's row flags change. The sole change to `merged.json` is the
     addition of `PRV-9`. Existing redirect destinations and page content outside the scoped Home additions and
     the 404 body match the PR base. T: `holly.spec.ts › changes stay within PRV-9 scope`.
  9. The rows this ticket builds (the Holly section, the photo of the three of us and the `404` page rows) are
     marked `built` in `docs/boards/sections.json`, `PRV-9` is added to `docs/boards/merged.json`, and PRV-22's
     fidelity suite (`e2e/fidelity.spec.ts`) passes for those rows at 1440 and 390 in light and dark, including the
     applicable owner-accepted deviations. Fidelity covers the visual look only: layout, spacing, type, colour,
     copy, image frames, section order, visible motion and both themes. It does not cover demo behaviour or exact
     easing. A width that no board draws is skipped and listed in the PR for QA. T: `holly.spec.ts › PRV-9 fidelity
     rows`.

**Amendment 2026-11-30 (orchestrator decision):** the Files scope adds `scripts/photos/manifest.json`, limited to entries for Holly's six prints and the group photo if it is served from `/img/`. Write them with the existing photo pipeline from PRV-8 if it can produce them; edit by hand only if it can't, and say which. Reason: `people.spec.ts › sized variants, no optimiser` requires every `/img/` request on `/preview/home` to be a manifest variant, and Holly's prints are on that page. The AC8 scope test allows this path. No other entries in the manifest change.

**Amendment 2 2026-11-30 (orchestrator decision):** the Files scope adds `e2e/people.spec.ts`, limited to the `sized variants, no optimiser` scenario. That check assumes every `/img/` request on the route is drawn at the narrowest portrait's width, which is wrong once the page holds the group photo and Holly's prints. Change it so each request is matched to the element that made it and compared with that element's own drawn width × DPR, keeping the same rule: no wider than twice the drawn width unless it's the smallest variant. The check must stay at least as strict for the portraits, so a planted oversized portrait still fails. No other scenario in the file changes.

**Amendment 3 2026-12-01 (orchestrator decision, after the Sol diff audit):** AC8 treats `docs/tickets/PRV-9.md`, this ticket's own file, as in scope, as every PRV ticket does. The scope test exempts that exact path and no other. AC9's motion-direction lines depend on PRV-33 (deterministic repeated-click motion), and the fidelity capture depends on PRV-10's `capture.ts` lazy-image fix. PRV-9 merges after both.

## Amendment (orchestrator, 2026-12-05)

- **Merge with main.** The branch merges main at `8467e44` (PRV-33, 14, 8, 37, 7 and 10 since its last base).
- **Server and client split.** PRV-37's photo-bundle guard forbids any photo manifest path in client code, and the
  Range's client JS on Home must stay within 8,192 bytes gzip (`range.spec.ts › small client, LCP holds`,
  `real-plates.spec.ts › static, phone-fit, small`). With Holly as one client component, her six print paths shipped
  as client code and the Range client measured 8,910 bytes. `components/holly/Holly.tsx` and
  `components/holly/Corgi.tsx` are now rendered on the server: they draw the words, headings, arrow icons and the
  drawing's lines and hand them, with the prints as plain props, to two new client files,
  `components/holly/HollyPile.tsx` (the pile, back and next, Age, the treat button) and
  `components/holly/CorgiFrame.tsx` (the drawing's moving groups). The Range client is now 7,918 bytes. Every `<img>`,
  preload, request and section's markup on `/preview/home` and the 404, at 1440 and 390 and DPR 1 and 2, before and
  after the pile is used, matches `c8c2b5e`. The scope test already allows both new files through
  `components/holly/`, so it is unchanged for them.
- **Photo manifest check in the scope test.** PRV-10 already lists `/img/holly-collar`, `/img/holly-chair` and
  `/img/holly-garden` in `scripts/photos/manifest.json` on main. Those entries stay as they are, and the scope test
  now requires only the prints the base manifest lacks to be added, and nothing else.
- **`docs/boards/merged.json` order.** Main's list, with `PRV-9` last, as the scope test requires.
- **Base server port.** The scope test serves the PR base on a port the operating system assigns, not one in a fixed
  range.

## Known gaps

- **Print and group photo sources.** Holly's six prints and the photo of the three of us are the boards' stand-ins; the owner's originals are still pending. Holly's pile asks for the 400 and 800 variants only and is served by a plain `<img>`, not the shared loader. Nose, side-eye and upside-down are listed in the photo manifest by hand at 400 and 800 (the pipeline's photo list is out of scope); collar, chair and garden use PRV-10's manifest entries, which add a 1200 variant the pile never asks for.
- **Lazy prints at 1440.** The Home pile lies about 2044 px down at 1440, inside Chromium's default lazy-load reach (3000 px when the connection is unknown), so "nothing requested before scrolling" is asserted at 390 (3292 px down, 240 px window) only. At 1440 the test checks that each print is lazy and that the three under the pile have no source until they show.
- **Duplicated heading.** The title and role are drawn twice, one copy per width (the other `display: none`), so the copy order matches the board at both widths.
- **PRV-10's capture fix.** The fidelity run needs the lazy-image scrolling in `scripts/boards/capture.ts`; it is on main from PRV-10 and this branch carries it through the merge with `8467e44`.
- **Client budget before the split.** On its own, `c8c2b5e` measured 9,425 bytes gzip for the Range client on Home, over the 8,192-byte budget, before the server and client split above brought it to 7,918.
- **Board motion lines (reference determinism).** `PRV-9 fidelity rows` still reports `home/holly` motion directions in states that click Next two or more times in a row, for example `[holly-3, 1440, light] motion image:2 direction: expected transition:transform enter x+y+, got transition:transform enter x-y+` (also holly-4 and holly-6 image:2 at 1440, holly-3 image:2 and holly-5 image:3 at 390, and in some runs the reverse). The board's script (`hLay`, `hMoved`, the 220 ms `transform` transition) is the same as the site's, and `x+y+` can only come from a click that interrupts the previous transition part-way, so the board's recorded values are mid-flight samples that differ by theme and run. The site is not changed for them; they go on the regeneration-race follow-up ticket with PRV-10's gallery lines. Expected failures until then.

## Follow-up STU-881 (2026-12-15)

### Holly motion recheck

- **Tested commit:** `45310ba8939b432aee398b532ecaffaa997b475e`, the merge base of PR-G's base and head.
- **Command:** `npx playwright test e2e/holly.spec.ts --project=chromium --grep 'fidelity rows$'`, held to one browser run at a time by the suite lock, run on that commit before PR-G changed any file.
- **Result:** pass. One test ran (`e2e/holly.spec.ts:97`, `PRV-9 fidelity rows`, Chromium) and passed in 2.7 minutes. It reached its comparisons and compared every `home/holly` state at 1440 and 390, in light and dark, including `holly-3` through `holly-6`.
- **Fidelity run report:** the Playwright HTML report of that run, `index.html`, sha256 `5cbfcef5d508a46d7d3ff01a08c7e15d9ed91c6baf6ec2fe4f1eec629c52104f`, and its JSON report, sha256 `5c86d127fcecead49f10d57fab8abef5238b282a6976bfe21fe183a53bdb619c`. The report's own git metadata names the commit above.
- **Motion-direction outcome, per state:**
  - `holly-3`: no mismatch.
  - `holly-4`: no mismatch.
  - `holly-5`: no mismatch.
  - `holly-6`: no mismatch.
- **Reading:** the `x+y+` against `x-y+` lines that "Known gaps" above reports as expected failures did not reproduce. PRV-33 made the board and site captures record repeated-click motion the same way, and the scenario now passes. The motion gap is closed at this commit.

### Amendment allowlist closure

- **Guard:** `ownPr()` in `e2e/holly.spec.ts` (line 830), used by the scenario `changes stay within PRV-9 scope` (line 988). It returns a skip when the PR base already holds `e2e/holly.spec.ts`. That scenario is the only reader of this ticket's amendment allowlist (`FILES_SCOPE` and `AMENDED_SCOPE`), so a skip skips the whole historical scope check.
- **PR-G base commit used as evidence:** `45310ba8939b432aee398b532ecaffaa997b475e`. It contains `e2e/holly.spec.ts`, so the guard skips on PR-G, and on every later PR.
- **Why it skips on PR-G:** the guard is meant for PRV-9's own PR, whose base lacked `e2e/holly.spec.ts`. PR-G's base holds `e2e/holly.spec.ts`, so `ownPr()` returns a skip and the allowlist never runs.
- **Recommendation:** close part (c). The allowlist is obsolete, because it can only run in PRV-9's own PR, and PRV-9 has merged. Part (c) stays open until the owner approves closure.
