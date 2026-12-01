PRV-14
# Writing in two views, and the post template

**Planned:** Sonnet, L, wave 3

- **Goal:** Writing is one mixed list with a technical and non-technical split, a search box and animated cards,
  which the new design retires. Split posts into the two views "How we build" and "Off the clock" with the drawn
  list and post templates, and validate frontmatter with a schema that fails the build on bad data.
- **Depends on:** PRV-4 (`Header`, `FilterGroup`), PRV-8 (the photo script, for the life covers), PRV-22 (the
  board rows and the fidelity suite AC 9 uses).
- **Scope:**
  - **Files:** may touch only `lib/posts-schema.ts`, the post loader in `lib/`, `types/index.ts`, the frontmatter
    of `content/blog/*.mdx`, `app/blog/`, `components/blog/`, the Writing link logic in
    `components/layout/Header.tsx`, the `.prose` block of `app/globals.css`, the covers under `public/blog/`, the
    redirects in `next.config.*`, `e2e/fixtures/urls.json`, `e2e/writing.spec.ts`, `e2e/blog-rework.spec.ts` and
    `e2e/blog-columnar-pad.spec.ts` (only the assertions AC 7 names), `perf-baseline.json`, and
    `docs/boards/sections.json`, `docs/boards/merged.json`.
  - **Perf baseline:** after the change, record the measured per-route first-load JavaScript values in
    `perf-baseline.json` under `current`, update `measured_sha`, and preserve `original` (PRV-1's rule).
  - **`lib/posts-schema.ts` (zod):** title, description (the summary), an ISO date, author, a required
    `category: "work" | "life"`, an optional `projectSlug` that must exist, an optional `madeUpFigures` (PRV-17),
    and a `cover` (`src`, `width`, `height`, `alt`) that is required when `category` is `life`. The post loader
    parses through the schema and rethrows validation errors with the filename. A lookup for an absent post slug still returns `null`. The slugs `work` and `life` are reserved.
  - **Migrate the 22 posts:** `technical` becomes `work`. "Our First Marathon Experience" and "Welcome to
    StudioSC" become `life` (default, §6 Q13), with the board's photos as covers (`holly-chair` and `us-three`),
    made by PRV-8's photo script into `public/blog/<slug>/`. The `Post` type follows.
  - **`/blog` redirects (308) to `/blog/work`:** no board draws a combined list. The redirect joins `redirects()`
    and `urls.json`. The header's Writing link stays `/blog`, as drawn, and is marked current on every Writing
    page.
  - **Two lists, both static:**
    - the board's two view links, "How we build" and "Off the clock", with `aria-current` on the current one.
      There is no "All" link and no search box;
    - **`/blog/work`** ("How we build", with "Notes from the projects on this page"): the project filter, using PRV-4's shared `FilterGroup` (All,
      Tally & Trace, Central Command, This site, Our workflow, where Our workflow is the posts with no project)
      with its polite count ("n posts", or "n of N posts" when filtered), and the board's ruled rows: date, title
      with its summary, and the project link when the post has one. `?project=<slug>` opens with that filter
      pressed (the case pages link it);
    - **`/blog/life`** ("Off the clock", with "Trips, food, Holly, and whatever we got up to lately"): the
      board's photo-led entries, two columns at 1440 and one at 390: the cover, the date, the title and the
      summary;
    - no reading time, no "Read more →" and no Framer. Both views join `urls.json`.
  - **Post page, as `pages-post-work-*` draws it:** the view's back link, the date and project line, the h1 and
    the summary, the prose at the board's measure, the "On this page" rail on desktop (from the post's H2s),
    "From the project" with the case-study link and the credit line when the post has a project, older and newer
    post, and "All of <view>". Prose is on the tokens (the `.prose` carve-out), and code is in the code face. Life
    posts use the same template with their own back link; `pages-post-life-*` is checked with PRV-16, which adds
    the Gallery.
- **AC:**
  1. Every post passes the schema, and no `technical` or `non-technical` value is left. Run invalid fixtures
     through the production build's post-loading path. Each case fails with the offending filename: missing
     category, either retired category, an invalid ISO date, an unknown `projectSlug`, either reserved slug (`work`
     or `life`), and a life post with an absent or malformed cover. Also run separate invalid fixtures with `title`, `description` or `author` omitted. Each fails through the production build's post-loading path and names the offending file. T: `writing.spec.ts › post schema`.
  2. `/blog` answers 308 to `/blog/work`. `/blog/work` and `/blog/life` list exactly their category's posts,
     newest first, at unchanged post URLs. Of the 22 existing posts, only `/blog/first-marathon` and `/blog/welcome` appear in Life,
     with the `holly-chair` and `us-three` covers respectively. The other 20 appear in Work. T: `writing.spec.ts › two lists and the redirect`.
  3. The h1s read "How we build" and "Off the clock", with the board's lines. The two view links are the only
     view switch, the current one has `aria-current`, there is no search box, and each view renders without JS.
     The shared header's Writing link keeps `href="/blog"` and has `aria-current="page"` on both lists and on work
     and life post pages. It is not current on a non-Writing page. The production build reports both `/blog/work` and `/blog/life` as statically prerendered routes. T: `writing.spec.ts › views as drawn`.
  4. On `/blog/work`, each filter value narrows the rows to its posts, the count reads as drawn, and
     `?project=tallyandtrace` opens with that filter pressed. The result count is announced through a polite live region. Open `/blog/work?project=<slug>` separately for `tallyandtrace`, `central-command` and `portfolio-site`. On first render the matching filter is pressed, only that project's rows are visible, and the count matches those rows. With JavaScript disabled, the same URL shows all work rows and the unfiltered count. T: `writing.spec.ts › project filter`.
  5. Work rows hold date, title, summary and the project link, ruled as drawn. Life entries lead with their
     cover, then date, title and summary. Neither shows a reading time or an arrow, and the detector finds no
     card grid. Each project-linked row points to `/work/<projectSlug>`. Rows without a project omit that link. Both Life cover images load and decode on the production build. T: `writing.spec.ts › rows and entries as drawn`.
  6. On a post, `.prose p` keeps the board's measure at 1440, `pre code` uses the code face, the rail lists the
     post's H2s at 1440, and, for work and life posts, the back and "All of" links target the post's own view. Assert the board's
     older and newer destinations on the illustrated work post and the single available neighbour on each of the
     two life posts. The contents links reach their H2 anchors. A project-linked work post has the correct
     case-study link and credit line, and a work post without a project omits that block. Request a `/blog/<slug>` with no matching MDX file and assert HTTP 404. T: `writing.spec.ts › post as drawn`.
  7. Nothing animates on load. No Writing list or post template imports or uses `framer-motion`, including through the components it renders. The `blog-rework` and `blog-columnar-pad` specs pass, updated only where they
     assert the old category value, the old filter, search or the combined list. T: `writing.spec.ts › still, and old specs
     pass`.
  8. The diff against the PR base touches only the paths in this ticket's Files scope bullet. Any other path fails.
     Every URL in `e2e/fixtures/urls.json` at the PR base keeps its status (a 308 still leads to a 200) and its
     shared navigation links, except that `/blog` now answers 308 to `/blog/work` and `/blog/life` is new; routes
     that later tickets build may still answer 404. Compare against the PR base and enforce the Files bullet's edit
     limits within each allowed path, including unchanged MDX bodies, unchanged CSS outside `.prose`, unchanged
     Next config outside `redirects()`, and legacy spec edits limited by AC 7. The URL fixture retains every
     existing entry, records `/blog` as a 308 to `/blog/work`, and adds `/blog/work` and `/blog/life` as 200
     entries. For each non-Writing page that renders `PostTeaser` at the PR base, compare its rendered teaser text, order and destinations against the base. T: `writing.spec.ts › changes stay within PRV-14 scope`.
  9. The rows this ticket builds (the `blog-work`, `blog-life` and `post-work` rows; `post-life` is PRV-16's) are
     marked `built` in `docs/boards/sections.json`, `PRV-14` is added to `docs/boards/merged.json`, and PRV-22's
     fidelity suite (`e2e/fidelity.spec.ts`) passes for those rows at 1440 and 390 in light and dark, including the
     applicable owner-accepted deviations. Fidelity covers the visual look only: layout, spacing, type, colour,
     copy, image frames, section order, visible motion and both themes. It does not cover demo behaviour or exact
     easing. A width that no board draws is skipped and listed in the PR for QA. Against the PR base, `sections.json` changes only the `built` flags for `blog-work`, `blog-life` and `post-work`. The sole change to `merged.json` is the addition of `PRV-14`. T: `writing.spec.ts › PRV-14
     fidelity rows`.
  10. Remeasure all six PRV-1 budget routes using its Chromium method on the audited production build. Retain the
      `/blog` key and measure that navigation through the redirect to `/blog/work`. Each `current` value equals the
      byte count from that run, `original` matches the PR base, and `measured_sha` binds to the PR under the
      inherited guard. T: `writing.spec.ts › measured JS matches current`. The inherited
      `guards.spec.ts › JS within baseline` also passes.

## Known gaps

Judgement calls and open items from the build, for QA and the owner.

1. **Proposed deviation, awaiting owner signature: the diagram in `post-work/article`.** The board draws the
   illustrated post's flowchart as hand-built boxes and arrows. The real post renders a Mermaid diagram from its
   MDX source, which cannot match the board's box structure, text order or height. Nothing was added to
   `docs/boards/deviations.md`; only the owner signs those. Proposed cells:
   - section: `post-work/article`
   - state: `default`
   - width: `1440, 390`
   - theme: `light, dark`
   - property: a diagram-frame kind (see below); selector `figure` on both the board and the built page
   - board: `figure` (the hand-drawn flowchart frame); built: `figure` (the Mermaid frame)
   - from: the post's diagram is Mermaid generated from the post's own MDX; the board's is a static drawing
   - accepted: blank until the owner signs; expires: `-`

   The existing property kinds (`copy`, `later`, `drawn`) cannot hide or equate a differing figure on both
   sides, so the cells above need either a new kind or a `later`-style hide applied to the built page too.
   That is a harness question for PRV-22's owner, not this ticket.

   The expected fidelity failures are confined to `post-work/article` (99 lines at 1440, 104 at 390, per
   theme) and two follow-on gap lines (`post-work/toc` "gap after post-work/article" and `post-work/more` "gap
   after post-work/toc"). The article's box height differs by 451px (board 2514, built 2965) and the diagram
   frame's height differs by the same 451px (board 464, built 915), so the remaining shift is the diagram's
   height. Text after the diagram is paired by order, so its lines mismatch once the diagram's labels differ.
   The full list is kept with the PR evidence. Every other PRV-14 row passes at both widths in both themes:
   `blog-work/list` (all five filter states), `blog-life/list`, `post-work/header` and the rest.
2. **Cover images use a plain `<img src>`** with the frontmatter's declared file and no `srcset`, not
   `next/image`, because the image loader and variant manifest are outside this ticket. PRV-16 adds the post
   variant manifest; the `srcset` can return then, listing only variants that exist.
3. **The board's cover `object-position`** is not applied: the post frontmatter has no field for it.
4. **The credit line's `/seth` and `/christine` links** point at pages PRV-10 builds. They are set to
   `prefetch={false}`. Why: with prefetch on, the post pages (a budget route) never settled on `networkidle`.
   The prefetches of the not-yet-built PRV-10 routes never settle. Follow-up: PRV-18's final perf pass should
   revisit whether those links should prefetch once PRV-10 has merged. Why a 404 RSC prefetch never settles is
   unexplained, and the first-load JS measurement depends on `networkidle`. The measurement helper was not changed.
5. **The `/blog` budget route** is measured through the redirect: Playwright follows the 308 and the 200 is
   `/blog/work`, so the `/blog` key records `/blog/work`'s first-load JS.
6. **Header**: the Writing link is rendered through a small client component (`WritingLink`) that reads the path,
   so `aria-current` is in the server HTML on both lists and on posts, with JS off. `MenuRouteHandler` is unchanged.
7. **Ties on one date** sort by slug descending, which is the order the board draws.
8. **Inherited, skipped in PR mode:** the `content-model.spec` test that requires a direct 200 for `/blog` is
   gated on `PRV3_BASE`.
9. **No `node_modules` existed** in the worktree; `npm ci` was run to install them.
9. **Perf budget, open decision:** rendering Writing's `aria-current` in the server HTML needs the header's Writing link
   to read the route, which is client JavaScript in the shared bundle. It adds 89 bytes of first-load JS on every
   budget route (for example `/` 272691 to 272780), and `perf-baseline.json` `current` may only go down, so
   `measured JS matches current` and `people.spec` `JS baseline records measured bytes` fail, and the inherited
   `chrome.spec` `plain chrome` fails because the header now imports a third client component. `current` was not raised. A variant that makes every nav link self-marking and
   drops the DOM loop in `MenuRouteHandler` costs +21 bytes, but it edits files outside this ticket's scope
   (`MenuRouteHandler.tsx`, a new `components/layout/NavLink.tsx`, and the inherited `chrome.spec` client-component
   list). Needs a decision: accept the bytes, or the wider variant.
