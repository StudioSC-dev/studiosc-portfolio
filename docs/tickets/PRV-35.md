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

- **Selectors.** Board: `ol > sc-for > li`, in the committed board's markup (the list's `sc-for` template). Built: `ol > li`, in `[data-board-section="blog-work/list"]` (PRV-14's `WorkList`).
- **Identity.** Decision 5: on the board, each title link's label through the `posts` data to its `/blog/<slug>` href; on the site, the title link's `href`. All 20 board titles resolve to exactly one entry at both widths.
- **Board row gap.** From the first two matched board rows in the same state, width and theme: the top of the second row's key elements less the bottom of the first's. Every covered state draws at least three rows, so no state needs a one-row rule.
- **Role edges (writer's note, for the orchestrator to confirm).** AC4 compares each role's left edge. At 1440 the project link is right-aligned: it ends at x 1320 in every row, and its left edge moves with the project's name (Tally & Trace, Central Command, StudioSC Portfolio, or none for workflow posts). A left-edge rule would fail an extra post whose project name differs in length from the reference row's, though it looks like a board row. So each role is compared at the edge the board's own rows keep: its right edge where the matched board rows share that edge and not the left one, its left edge otherwise. On the committed references this holds the 1440 project link at its right edge in `default` and `default-rm` only (light and dark), where several projects appear; in each filter every row shares one project, so its left edge is constant and is kept. Every other role, at both widths, keeps its left edge.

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
