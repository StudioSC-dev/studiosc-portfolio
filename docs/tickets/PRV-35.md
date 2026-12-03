PRV-35
# Let a signed deviation allow blog list posts the board doesn't draw

## Amendment (orchestrator, 2026-12-02)

The writer stopped at AC1 because the evidence contradicted the inventory. Both decisions fall within the owner's 2026-12-02 "Allow new posts" signature; no new owner question.

Evidence (writer, 2026-12-02):

> At edd61b7 and in PRV-14's d9a7d2b, sections.json gives blog-work/list these states: `default, filter-tt, filter-cc, filter-site, filter-workflow`. spec.json has a reference for each of them, at both widths and themes, with and without reduced motion. `filter-dev`, `filter-live` and `filter-qa` are states of `work/list`, the projects page, not of the blog.
>
> PRV-14's `filterOf()` files a post under its `projectSlug`, or under "workflow" if it has none. Main's new post has `projectSlug: "tallyandtrace"`, so it adds a row under **filter-tt**, which the ticket doesn't cover. The earlier PRV-34 scratch merge shows this: at 1440 light, filter-tt had 32 key failures, 12 gap failures and a box failure; at 390 there are lines like `key heading:10: expected none, got TallyAndTrace: …` and `box height: expected 2240, got 2451`.
>
> WorkList prints `${rows.length} posts`, or `${shown.length} of ${rows.length} posts` when a filter is on. One extra post changes that text in every blog-work/list state, including filters that gain no row. The same log shows filter-cc, filter-site and filter-workflow each failing on copy (expected `4 of 20 posts`) and on the count's box (`key text:1 x: expected 1227, got 1232`, `width: expected 93, got 88`). AC3 compares "everything else in the section" exactly, so these failures would remain. blog-life/list has no count.

Decisions:

1. **States.** D18 covers blog-work/list `default, filter-tt, filter-cc, filter-site, filter-workflow`, each with its `-rm` variant, at 1440 and 390, light and dark. This replaces the sections and states named in Scope, AC1 and AC5 (`filter-dev`, `filter-live`, `filter-qa` are dropped; `filter-tt` and `filter-workflow` are added; blog-life/list is dropped, decision 3), and D18's state cell lists them.
2. **Count line (AC3 addition).** The `rows` kind also covers the list's count line:
   - its numbers must equal the rows actually shown and the total;
   - its font family, size, weight and colour are compared exactly;
   - its box is anchored by its right edge, and its y moves with the same row-height adjustment.
   T: the AC2–AC4 scenario. Planted: a wrong count (`4 of 20` printed when 21 rows exist) fails; a correct count passes with an extra post in an unrelated filter.
3. **blog-life/list is dropped from D18 (option (a)).** At 1440 its list is a two-column grid (`grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2.5rem 3rem`; headings at x 120 and 744, both at y 718); at 390 it is one column (`gap: 2rem`). An extra post there takes a grid slot rather than a row, which the row-height adjustment can't express. Known gap: the first life post beyond the board (expected with PRV-20) needs a grid-slot rule and its own signed row.
4. **Synthetic pages for the harness.** AC2–AC4, AC6 and AC7 run on synthetic in-page pages and reference rows inside `fidelity-harness.spec.ts`, measured by the same in-page script. The fixtures stay untouched, `catches each kind of drift` passes unchanged, and AC8 on the scratch merge proves the real integration.
5. **Board identity.** A board row is a title link in the reference: a `control` key inside a `heading` key with the same label. Its label is resolved through the board's own script data (the `posts` array's `title` and `href`) to its href, comparing the title as a key's label reads it (whitespace collapsed, the first 40 characters). On the built side a row's identity is its title link's `href` (the first link in its first heading). A title missing from the board data, or one matching more than one entry, fails.

Inventory (AC1), from spec.json at edd61b7:

| Board (width) | States, each light and dark, with `-rm` | Board rows | Count line (`text:1`) | Count key box (x, y, w, h) |
|---|---|---|---|---|
| `pages-blog-work-desktop.dc.html` (1440) | `default` | 20 | `20 posts` | 1259, 304, 61, 24 |
| | `filter-tt` | 9 | `9 of 20 posts` | 1227, 304, 93, 24 |
| | `filter-cc` | 4 | `4 of 20 posts` | 1227, 304, 93, 24 |
| | `filter-site` | 3 | `3 of 20 posts` | 1227, 304, 93, 24 |
| | `filter-workflow` | 4 | `4 of 20 posts` | 1227, 304, 93, 24 |
| `pages-blog-work-phone.dc.html` (390) | `default` | 20 | `20 posts` | 16, 300, 358, 20 |
| | `filter-tt` | 9 | `9 of 20 posts` | 16, 300, 358, 20 |
| | `filter-cc` | 4 | `4 of 20 posts` | 16, 300, 358, 20 |
| | `filter-site` | 3 | `3 of 20 posts` | 16, 300, 358, 20 |
| | `filter-workflow` | 4 | `4 of 20 posts` | 16, 300, 358, 20 |

At 1440 the count line is right-aligned (its box ends at x 1320 in every state); at 390 it is a full-width block. Its right edge is the anchor in both.

For every state above:

- **Selectors.** Board: `ol > sc-for > li`, in the committed board's markup (the list's `sc-for` template: one `li`, the post-row template, at x 120 and 1200 wide at 1440, x 16 and 358 wide at 390). Built: `ol > li`, in `[data-board-section="blog-work/list"]` (PRV-14's `WorkList`).
- **Identity.** Decision 5: on the board, each title link's label through the `posts` data to its `/blog/<slug>` href; on the site, the title link's `href`. All 20 board titles resolve to exactly one entry at both widths.
- **Board row gap.** From the first two matched board rows in the same state, width and theme: the top of the second row's key elements less the bottom of the first's. Every covered state draws at least three rows, so no state needs a one-row rule.
- **Role edges.** AC4 compares each role at the edges the board's own rows hold: its left edge where the matched board rows share it, its right edge where they share that, and where they share only the right edge (a right-aligned label of any length), its rendered text's right edge too. At 1440 the project link ends at x 1320 in every row while its left edge moves with the project's name, so in `default` and `default-rm` it is held at its right edge and its text's right edge; in each filter every row shares one project and both its edges are held. Block roles (title, date, summary) hold both edges at both widths.

## Diff audit round 1 (Sol, 2026-12-03): fixes

Sol's diff audit of 6c90b2c came back NO-GO (5 critical, 3 warning). The orchestrator's rule: a signed deviation fails closed and never hides drift. Each fix carries a planted case in the PRV-35 harness scenarios.

1. **A title link must name a new post.** Each title link resolves to a canonical post: its path on its site, without a trailing slash. A built row whose link is a fragment, the page itself, another site or an address that doesn't resolve fails the row's resolution, and the section is compared as if unsigned. So does an extra row whose post is in the board's data under any filter (drawn elsewhere, so not new). Planted in `a rows row still reports each kind of drift`: `href="#"` on the extra row, and a post of the board's data shown in a state that doesn't draw it. Each gives one `rows R1` line followed by exactly the unsigned comparison.
2. **The count line is the count element.** The in-page capture records each element outside the matched rows whose visible text (never its `aria-label`) reads as a count line, with its key, box and text box; it is marked in the section's copy, so only its own text is replaced. On the board, a post row's keys are never read as the count. Planted in `a rows row allows posts the board doesn't draw`: visible `3 posts` with label `4 posts` fails (`count: expected 4 posts, got 3 posts`); a post titled `4 posts` on both sides passes with a correct count and fails a wrong one (`expected 4 posts, got 5 posts`). Its text must also sit in its box as the board's count template does: ending at the box's right edge at 1440, starting at its left edge at 390 (a full-width block there), read from the committed board's own markup. The first AC8 rerun caught a text-right-edge rule that would have failed every 390 state. Planted: 8px of right padding on the count element keeps its box's edge and moves its text, and fails (`count text right edge: expected 820.01, got 812.01`).
3. **The extra row's own box.** Its element's left edge and width are compared with the board's post-row template's; child bounds are used only for spacing, gaps and the fold. Planted: the row 100px narrower, its children unmoved, fails (`extra /blog/y width: expected 800, got 700`). To keep a narrower grid column caught once the row's box is its own, each role's right edge is compared too where the board's rows hold it (the existing plant now reads `text 3 right edge: expected 800, got 780`).
4. **A right-aligned role's rendered text.** Where the board's rows hold only a role's right edge, its rendered text's right edge (a text range) is compared with the board template's. Planted: 12px of right padding on the project link, which keeps its box's right edge and moves its text, fails (`control 2 text right edge: expected 800, got 788`).
5. **Exactly a board row's roles.** An extra row must match a board row's role signature in full; failing that, each role no board row here has is reported before the row's keys are taken out. Planted: an image inside the row's bounds that moves nothing fails (`extra /blog/y image 1: expected only roles a board row here has`).
6. **The board selector matches the post-row template.** On the committed board each match must be an element the board repeats (an `sc-for`'s child) holding one title link, and together the matches must hold every key between them. Planted in `a rows row suppresses only where it is signed`: board selectors `h1` and `ol` each give one `rows R1 board` line followed by exactly the unsigned comparison. The synthetic boards now put their rows in an `sc-for`, as the committed boards do, and their titles vary in length, as real titles do.
7. **Filtered-only local runs.** No code change; see Known gaps.
8. **AC8 in both motion modes.** See the AC8 record below.

### Final fix pass (Sol recheck r1, 2026-12-03)

Sol's recheck of acabb36 confirmed sol#2, #3, #5, #6, #7 and #8 fixed and upheld sol#1 and sol#4, with three new warnings. The orchestrator's decisions, applied with no further audit; each planted case passes on acabb36 and fails here:

- **sol#1.** A new post's identity must be a post of the site's content: `/blog/<slug>` for a post in `content/blog`. The site's root, an alias of the list page (`/blog/work/`) and any other path fail closed, and the section is compared as if unsigned. Planted in `a rows row still reports each kind of drift`: `href="/"` and `href="/blog/work/"` on the extra row.
- **r1#1.** A count line's explicit `aria-label` must agree with its visible text, checked before the count is normalised; the visible text alone counts the rows. Planted in `a rows row allows posts the board doesn't draw`: `4 posts` shown with the label `3 posts`.
- **r1#3.** Where the board's rows share neither of a role's edges, its left edge is still compared with the reference row's, as before the first fix round. Planted in the same test: a project at x 650 against board rows at x 700, 710 and 720.

### AC8 record (writer, 2026-12-03)

Inputs: this branch at 9a93305 (the code head after these fixes; only this ticket changes after it), PRV-14's branch at d9a7d2b (its current head), and main at 9804df4. The scratch merge merges d9a7d2b into 9a93305, taking PRV-14's side of the five files that conflict with main's PRV-5 (`RangeHome.tsx`, `Plate.tsx`, `merged.json`, `urls.json`, `range.spec.ts`). It then adds three scratch-only commits:

- it maps `tallyandtrace-wishlist-free-flow`'s `category: "technical"` to `work`, as PRV-14 maps the rest;
- it plants a second post the boards don't draw (`planted-second-extra-post`, a workflow post dated 2026-11-30);
- it lets `PRV-14 fidelity rows` run in either motion mode: the test passes `rm: false`, and the scratch commit takes it from an environment switch and adds `-rm` to the expected comparisons in reduced motion.

Results, run with one worker and no retries:

- `PRV-14 fidelity rows` with motion on (every blog-work/list state at 1440 and 390, light and dark, both extra posts shown): passed.
- The same test in reduced motion (the `-rm` states): passed.
- The same merge with the D18 line deleted: failed in both modes. The first lines are `blog-work/list [default, 1440, light] box height: expected 3661, got 3997` and `key heading:1 height: expected 32, got 64`, and the same with `default-rm` in reduced motion.

**Planned:** the orchestrator chose the model (no routing row): Opus, size S–M, a wave 2 fix. This is harness work like PRV-34. It unblocks PRV-14's list rows once main gains posts.

- **Goal:** The blog boards were drawn from the posts that existed then. Every epic adds a post (owner rule, 2026-11-13), so the built blog lists will always hold posts the board doesn't draw.
  - Main already has one: `content/blog/tallyandtrace-wishlist-free-flow.mdx`, from 4acea3f on 2026-11-27. On a scratch merge of PRV-14 with main, `blog-work/list` fails because the reference lists 20 posts and the site shows 21.
  - On 2026-12-02 the owner signed the rule: "Allow new posts: blog lists may hold posts the board doesn't draw. Posts on the board are still compared exactly; each extra post must look like a board row (same layout, type and spacing)."
  - No existing kind can express this. `later` hides board elements, `copy` replaces text, and `frame` (PRV-34) compares one element as a box. This ticket adds a kind for extra list rows and records the signed row.
- **Depends on:** PRV-34, which changes the same comparison code. Stack this on PRV-34's branch head after its fix round, and rebase onto main once PRV-34 merges. PRV-14 merges after this ticket.
- **Scope:**
  - `scripts/boards/` and the fidelity comparison it feeds (`e2e/fidelity.spec.ts` and its helpers): the new kind only.
  - `docs/boards/deviations.md`: the kind's description in the header list and one new row, D18, as in AC5. No other row changes.
  - `e2e/fidelity-harness.spec.ts`: the scenarios below.
  - `docs/tickets/PRV-35.md`: this ticket.
  - **Covered sections (inventory):**
    - `blog-work/list` in `default` and its five filter states (`filter-cc`, `filter-dev`, `filter-live`, `filter-qa`, `filter-site`);
    - `blog-life/list` in `default`;
    - each of these with its reduced-motion (`-rm`) variant where the references have one.
    These are the blog-post lists a new post adds a row to.
  - **Not covered:** fixed-count selections swap a post rather than add a row, so they are outside the owner's ruling: `home/writing`, the `post-work/more` and `post-life/more` older/newer links, and any "latest N" list.
  - Out of scope: site code, board HTML, and any change to `docs/boards/spec.json`, `docs/boards/ref/`, `manifest.json` or `sections.json`. Tolerances stay the same.
- **AC:**
  1. **Inventory.** D18 covers exactly the covered sections and states listed under Scope. For each one, the writer records in the ticket:
     - the selectors that identify one post row on the board and on the built page;
     - how a row resolves to a post identity (the post it links to);
     - how the state obtains its board row gap (AC3).
     If the evidence shows a covered state can't hold extra rows, or that an uncovered section grows, stop and report it before building.
     T: `fidelity-harness.spec.ts › D18 is the owner's signed rows row` checks that D18 covers exactly the inventory, and that each listed selector pair finds post rows on both sides in its listed states. The supporting evidence is reviewed in the work audit.
  2. **The kind.** A new property kind, `rows`, is described in `deviations.md`'s header list. The board value is a row selector on the board, and the built value is a row selector on the built page, scoped to the row's section.
     - Each built row is matched to at most one board row by the post it links to, and each board row to at most one built row.
     - A built row with no board counterpart is an extra row.
     - A board row with no built counterpart is still a failure.
     - Matched rows keep the board's relative order. A reorder is a failure.
     - Each selected row must resolve to a post identity using the inventory's matching rule. An unresolved identity, or a repeated identity on either side, is a fidelity failure.
     - An extra row must identify a distinct post that is absent from the board rows.
     T: `fidelity-harness.spec.ts › a rows row allows posts the board doesn't draw`.
  3. **Board rows still compared exactly.** Matched rows, and everything else in the section, are compared exactly as today (copy, boxes, motion), except for one adjustment. Before comparing, positions are adjusted by exactly the space the extra rows take up above them: each extra row's height plus one board row gap. Nothing else is adjusted. The same adjustment applies to the section's own height and to the gap lines of the sections that follow, through the same endpoint rule as PRV-34's AC2.
     Each covered state records how it obtains its board row gap. If a state draws only one row, the writer identifies board evidence for the gap in the same list layout at the same width. That gap is used for both this adjustment and AC4's spacing check.
     T: the same scenario. The fixture inserts one extra row at the top, one in the middle and one trailing, and the board rows, the section height and the next section's gap then pass. Planted: an independent extra 8px shift is still reported. If any covered state draws only one row, include a one-row board fixture with an extra built row. Assert that the documented board gap is used for both the position adjustment and the neighbour spacing check.
  4. **Extra rows look like board rows.** Each extra row is compared with the board's rows, never with nothing:
     - the reference is a drawn row of the same layout, at the same width and theme;
     - its left edge and width match the reference row's, within the key tolerance;
     - each child role a board row has (for example title, date, summary, tags), the extra row has too, with the same font family, size, weight and colour as that role in the board rows, and the same left edge;
     - the vertical spacing between its child roles matches the reference row's, allowing a role's text to wrap onto more lines;
     - the vertical gap to its neighbours equals the board's row gap, within tolerance;
     - its height and copy are not compared, since titles wrap differently.
     Each extra row's copy, boxes and motion are left out of the ordinary comparison.
     T: the same scenario. In the passing fixture, one extra row has a title that wraps onto an additional line, so the row is taller than its reference, while the required child-role spacing and neighbour gaps are kept. Assert that this extra row passes and that AC3 uses its measured height. Planted extra rows each fail on their own, one change at a time:
     - row width;
     - row left edge;
     - a child role's left edge;
     - title font family, size, weight or colour;
     - a missing date;
     - spacing between child roles;
     - the gap to a neighbour.
  5. **The signed row.** `deviations.md` gains one row, D18, with the following cells:
     - the sections and states from AC1, both widths `1440, 390` and both themes `light, dark`;
     - property `rows`, with the board and built row selectors from AC1;
     - from: `blog lists hold posts published after the boards were drawn; each extra post must look like a board row (owner, 2026-12-02)`;
     - accepted: `owner, 2026-12-02`;
     - expires: `-`.
     Every selector must match at least one row in each listed section and state, on both sides.
     T: `fidelity-harness.spec.ts › D18 is the owner's signed rows row` checks every cell.
  6. **Same signing and expiry rules.** A `rows` row suppresses nothing unless its `accepted` cell reads exactly `owner, YYYY-MM-DD` and its section, state, width, theme and selectors all match. It stops suppressing once its `expires` ticket is in `merged.json`.
     T: the same scenario, changing one field per case.
  7. **Drift is still caught.** The existing `catches each kind of drift` scenario passes. With a `rows` row in place, each of these is still reported:
     - a missing board row;
     - two board rows swapped;
     - a changed board-row title;
     - a selector matching zero rows on either side;
     - a box change outside the rows;
     - a duplicate post identity on either side;
     - an unresolved row link;
     - a motion change on a matched board row while the signed `rows` deviation is active.
     T: `fidelity-harness.spec.ts › catches each kind of drift` (extended).
  8. **PRV-14 passes with main's posts.** Use a scratch merge of this head with PRV-14's branch and current main, mapping the new post's `category: "technical"` to `work` the way PRV-14 maps the other posts. On it, `PRV-14 fidelity rows` passes at 1440 and 390 in both themes, in default and reduced motion, against committed references. The scratch merge also plants a second extra post, which must pass as well.
     T: `e2e/writing.spec.ts › PRV-14 fidelity rows`, run on the scratch merge. The writer records the input commit SHAs and the result for the work audit. This ticket doesn't change PRV-14's branch.
  9. **Scope.** `git diff --name-only --no-renames <base>...<head>` lists only Scope paths. In `deviations.md` the only changes are the kind's description and D18. `spec.json`, `ref/`, `manifest.json`, `sections.json` and the tolerances equal the PR base.
     T: `fidelity-harness.spec.ts › PRV-35 changes only scoped paths`.
- **Running the scenarios:** AC1–AC7 and AC9 run in CI. Run AC8 locally on the scratch merge and record the result for the work audit. Record the CI `test` job result at the PR head in the PR body.

## Known gaps

- The ticket audit stopped after 2 rounds (portfolio cap, owner 2026-11-24). Round 2's three warnings were applied in this final pass and not re-audited: the one-row fixture, matched-row motion drift, and the wrapped extra row.

- Fixed-count selections (`home/writing`, the older/newer links in `post-*/more`) can change their copy when a post is added. This rule doesn't cover them; if one fails, that's a separate owner question.

- A post removed from content still fails its board row by design (AC2). Removing a drawn post needs a new owner-signed row.

- A right-aligned role's rendered text edge comes from a text range over the element, so a descendant element's box can hold the range's right edge fixed while its text moves (Sol, recheck r1, upheld sol#4). It needs deliberately constructed markup on our own site; PRV-14's project label is a plain link, whose padding case fails as it should.

- An inline element wrapping the count text (`<p><span>4 posts</span></p>`) makes the span the count line, which is no key, so a correct count fails with `a count line that is a key, got none` (Sol, recheck r1, warning 2). That is a false failure, not hidden drift; PRV-14's real count markup passes AC8.

- A `FIDELITY_ONLY` run narrowed to a filtered state alone doesn't capture the list's default state, so a correct count line is reported as `not measured` (Sol, diff audit round 1, warning 7). That is a false failure in a local mode, not hidden drift; CI always captures the default state.
