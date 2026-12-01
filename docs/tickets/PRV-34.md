PRV-34
# Let a signed deviation treat a diagram as one opaque frame

**Planned:** model chosen by the orchestrator (no routing row): Opus, S–M, wave 2 fix. Harness work like PRV-22 and PRV-27. It unblocks PRV-14's fidelity rows in CI.

- **Goal:** The work-post board (`post-work/article`) draws the example post's flowchart as hand-built boxes and arrows. The real post renders a Mermaid diagram from its MDX, so the two can never match box for box: PRV-14 measured 99 failing lines at 1440 and 104 at 390 per theme, all inside or after the diagram, plus one knock-on gap line each in `post-work/toc` and `post-work/more`. The diagram frame is 464px tall on the board and 915px built; the article differs by the same 451px. The owner signed this difference on 2026-12-01 ("Accept the difference": the post keeps its real Mermaid diagram, at both widths and both themes). The existing kinds (`copy`, `later`, `drawn`) cannot express it, because the differing element exists on both sides. This ticket adds a kind that compares such an element as one frame, and records the signed row.
- **Depends on:** PRV-30 (it changes `e2e/fidelity-harness.spec.ts` heavily). Start from main after PRV-30 merges. PRV-14 merges after this ticket.
- **Scope:**
  - `scripts/boards/` and the fidelity comparison it feeds (`e2e/fidelity.spec.ts` and its helpers): the new kind only.
  - `docs/boards/deviations.md`: the kind's description in the header list, and one new row, D17, exactly as in AC4. No other row changes.
  - `e2e/fidelity-harness.spec.ts`: the scenarios below.
  - `docs/tickets/PRV-34.md`: this ticket.
  - No site code, no board HTML, no change to `docs/boards/spec.json`, `docs/boards/ref/`, `manifest.json` or `sections.json`. Tolerances unchanged.
- **AC:**
  1. **The kind.** A new property kind, `frame`, is described in `deviations.md`'s header list. For a row of that kind, the board value is a selector on the board and the built value is a selector on the built page, scoped to the row's section. For each state, width and theme the row names:
     - each selector must match exactly one element; zero or more than one is a reported failure naming the row;
     - the two elements are compared on left edge, top edge, width and presence, with the usual tolerance (AC2 applies to the top edge only when it follows an earlier matched frame);
     - the elements' descendants are excluded from every comparison (copy, boxes, motion) on both sides;
     - the height may differ.
     T: `fidelity-harness.spec.ts › a frame row compares a differing element as one frame`.
  2. **Height carried forward, exactly.** Where the frame's height differs by Δ, positions that follow it are compared after removing exactly Δ, and nothing else: later boxes in the same section, the section's own height, and the gap lines of the sections that follow it on the same page. Δ is measured per state, width and theme, never configured. Each downstream gap is compared through its two endpoints: Δ is removed from each endpoint that follows the frame in the page layout, so a gap with both endpoints after the frame is unchanged and a gap with one endpoint after it shrinks by Δ. T: same scenario, with a fixture whose frame grows by a known amount and whose following content, section height and next section's gap then pass. It checks two downstream gaps, one with a single adjusted endpoint and one with both endpoints adjusted. Planted: an independent extra 8px shift after the frame, beyond Δ, is still reported.
  3. **Same signing and expiry rules.** A `frame` row suppresses nothing unless its `accepted` cell reads exactly `owner, YYYY-MM-DD` and its section, state, width, theme and selectors all match, and it stops suppressing once its `expires` ticket is in `merged.json`, like every other row. T: `fidelity-harness.spec.ts › a frame row compares a differing element as one frame`, changing one field per case: a missing or malformed `accepted` cell, a mismatched section, state, width or theme, and an `expires` ticket present in `merged.json` each leave the baseline failures in place.
  4. **The signed row.** `deviations.md` gains exactly this row (D17), with these exact selectors. Each must match exactly one element in the section, the diagram frame on its side: the board files `pages-post-work-desktop.dc.html` and `pages-post-work-phone.dc.html` each hold one `figure`, the diagram frame; on the built post, `components/blog/Mermaid.tsx` renders the diagram as a `figure`, and its loading placeholder carries `aria-busy`, which the built selector excludes:
     - section `post-work/article`; state `default`; width `1440, 390`; theme `light, dark`; property `frame`;
     - board: `figure`; built: `figure:not([aria-busy])`;
     - from: `the post's diagram is Mermaid generated from its own MDX; the board draws a static flowchart (owner, 2026-12-01)`;
     - accepted: `owner, 2026-12-01`; expires: `-`.
     T: `fidelity-harness.spec.ts › D17 is the owner's signed frame row` checks every cell.
  5. **Drift is still caught.** The existing "catches each kind of drift" scenario passes. A frame row still reports: zero matches and two matches on each side, exercised independently, with every failure naming the frame row; a left-edge, top-edge or width change beyond tolerance (the top edge shifted on its own while its height and the surrounding layout stay fixed); a copy change outside the frame; and a box change outside the frame. T: `fidelity-harness.spec.ts › catches each kind of drift` (extended).
  6. **PRV-14 passes.** On a scratch merge of this head with PRV-14's branch, the `PRV-14 fidelity rows` scenario passes at 1440 and 390 in both themes against committed references, with no failure lines for `post-work/article`, `post-work/toc` or `post-work/more`. T: `e2e/writing.spec.ts › PRV-14 fidelity rows` (on PRV-14's branch), run on the scratch merge at both widths and in both themes. The writer records the two input commit SHAs and the result for the work audit; PRV-14's branch is not changed by this ticket.
  7. **Scope.** `git diff --name-only --no-renames <base>...<head>` lists only Scope paths. In `deviations.md` the only changes are the kind's description and D17. `spec.json`, `ref/`, `manifest.json`, `sections.json` and the tolerances equal the PR base. T: `fidelity-harness.spec.ts › PRV-34 changes only scoped paths`.
- **Running the scenarios:** AC1–AC5 and AC7 run in CI. Run AC6 locally on the scratch merge and record the result for the work audit. Record the CI `test` job result at the PR head in the PR body.

## Known gaps

- The ticket audit stopped after 2 rounds (portfolio cap, owner 2026-11-24). Round 2's two warnings (the frame's top edge is compared; zero and two matches are tested on both sides) are applied in this final pass and not re-audited.
- If a later post adds a second figure to `post-work/article`'s route, D17's selectors match twice and the check fails by design (AC1); the row then needs a narrower selector, which is a new owner-signed row.
