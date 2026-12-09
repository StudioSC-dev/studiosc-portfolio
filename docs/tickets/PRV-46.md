# fidelity harness: signed copy rows at regen, and frame rows on lists

**Planned:** Opus, M

- **Goal:** Two signed rows of PRV-11's deviation draft cannot pass the harness as it stands (both found by running
  PRV-11 against main at 99f25c6, `work/list`):
  - D31–D34 (`copy`, `10 projects` to `4 projects`, and the filtered counts). A `copy` row only swaps the text in the
    check's copy comparison. The reference is still rendered with the board's text, so the count line's box is
    measured for `10 projects`: at 1440 it fails on x (1246 against 1252) and width (74 against 68) with nothing a
    row can say about it. The kind should render the reference with the text the row signs, so the geometry is
    compared exactly.
  - D28 (`frame`, the project cards' preview frames). A frame row compares one element on each side. The list draws
    four cards, so the site's selector matches four elements and the row fails ("one element matching"), the board's
    markup is an unexpanded `sc-for` template that cannot give the reference's keys, and the board's frame is not a
    key element. The kind should pair a list's frames one to one with the frames of the rendered reference.
  This ticket adds both. It makes the harness apply the owner's signed rows more precisely and makes no comparison
  more lenient: no tolerance is added anywhere.
- **Depends on:** nothing merged-pending. Start from main (99f25c6, PRV-43 merged). PRV-11 adds the rows (D28–D35)
  and the `render` entries in `sections.json` once this lands; this ticket adds neither.
- **Design:**
  - **Copy rows at regen (opt-in, as `omit` is).** A section's `sections.json` row may carry `render: [{ "text":
    "<board text>" }, ...]`. For each active `copy` row whose built value is not empty and whose board value is a
    `render` text of the row, `boards:regen` renders the reference, for the states, widths and themes the row names,
    with that element's whole text replaced by the built value. The element is the one within the row's board element
    whose whole text is the board value, found exactly as `omit` finds it, once the state is reached and before the
    measure (the board script computes a count line from its data, so the replacement is the last step). A text that
    is not the whole text of exactly one element stops regen, naming the row. The capture records the copy rows it was
    rendered with (id, section, board text, built text). The check fails every row it checks from a reference
    rendered with other copy rows than regen would plan today, until regenerated, as `rows-omitted` does. The copy
    comparison itself does not change: where the reference already reads the built text there is nothing to replace.
    A `copy` row with no `render` entry behaves as it does today, so every committed reference is unchanged.
  - **Frame rows on lists.** When regen renders a capture and a signed `frame` row in force for it matches two or
    more elements of the rendered board (after the state is reached and any rows are left out), it records the
    frames: each one's box (relative to its row, as keys are), the key it is (or none), the keys inside it and the
    keys holding it, whether it is shown, and the row's copy without them, with the selector it matched. The
    selector is the row's board value with its `sc-for` steps removed (the runtime's rendered board has no `sc-for`
    elements). Elements inside a row a rows-omitted row left out are not drawn, so they are not counted or recorded. A row that matches none or one element records nothing, and is resolved from the committed markup as
    it is today.
  - **The check pairs them.** Where the reference holds the frames recorded for the row's current board value, the
    row is resolved from them, not from the markup: the site's selector must match exactly as many elements as the
    reference recorded, and the i-th site element is the frame of the i-th reference frame. Each pair is then a frame
    row exactly as one is today: shown on both sides; left edge, top edge and width compared within a key's
    tolerance, the height free; what is inside each frame left out on both sides (copy, keys, motion); the elements
    of no two frames (of this row or another) holding, inside or overlapping each other; no key but a frame's
    ancestors across its height; the keys after it compared with the pairs' height differences removed, each
    folded once, for the keys, the section's height and the gap lines after it. The frames are named `<id>.1`,
    `<id>.2`, ... A board frame need not be a key element in list mode (the reference records its own box); a site
    frame that is a key is renamed as it is today. A recorded selector that is not the row's current board value
    leaves the row as a failure naming it, until regenerated. Frame rows on a single element are untouched.
  - **The refusal where a control is checked stays** (PRV-34 final round, rule 1). This ticket does not relax it; it
    reports what relaxing it would take (below).
- **Scope:**
  - **Files:** may touch only `scripts/boards/plan.ts`, `scripts/boards/capture.ts`, `scripts/boards/inpage.js`,
    `scripts/boards/check.ts`, `scripts/boards/compare.ts`, `scripts/boards/model.ts` (the records, written only
    when there is one, and the `render` field), `scripts/boards-regen.ts`, `e2e/fidelity-harness.spec.ts` (the
    scenarios below), the two kinds' entries in `docs/boards/deviations.md`'s header list, and
    `docs/tickets/PRV-46.md`.
  - No deviation rows, no board HTML, no `sections.json`, `manifest.json`, `spec.json`, `ref/` or `merged.json`
    changes, no tolerance changes.
- **AC:**
  1. **A signed copy row renders the reference.** For a `copy` row with a built value, on a section whose row names
     its board text in `render`, the reference for each state, width and theme the row names reads the built text in
     that element, and the check compares its box exactly: a site whose count line is the built text passes, one
     whose line is wider or shifted by a pixel fails. T: `fidelity-harness.spec.ts › a copy row renders the
     reference with the signed text` (the fixture site, at 1440 and 390, with the count-line plant).
  2. **It applies only where it is signed and named.** An unsigned or expired row, a section whose row has no
     `render` entry for the text, a state, width or theme the row does not name, and an empty built value (`omit`'s)
     leave the reference as the board draws it. A text that is not the whole text of exactly one element stops regen,
     naming the row. A reference rendered with other copy rows than regen plans today (edited, unsigned, narrowed,
     expired, removed or newly signed) fails every row checked from it until regenerated. T: `› a copy row renders
     only where it is signed and named`.
  3. **Frames on a list pair one to one.** With a signed frame row whose board selector matches n >= 2 rendered
     elements and whose site selector matches n, each pair is compared as a frame (AC text above): a site that
     differs from the board only inside the frames, or in the frames' heights, passes, with every edge after a frame
     compared with the height differences removed; the same site fails without the row. T: `› frame rows pair a
     list's frames` (n = 4 and n = 3 cards, at 1440 and 390), and `› frames of rows a rows-omitted row left out are not recorded`.
  4. **A pair cannot hide a real difference.** The row fails, naming it and the pair, for: a different count on the
     site (fewer or more than the reference's), a pair whose left edge, top edge or width differs, a hidden frame
     on either side, frames of the same row or of two rows that overlap or hold one another, a key across a
     frame's height that is not its ancestor, a selector the reference did not record (stale or edited), and a
     difference outside the frames (a card's heading, a gap, the count line), which is still reported. T: `› frame
     rows on a list cannot hide a real difference` (one plant per failure above).
  5. **Frame rows on a single element are untouched.** A row that matches none or one rendered element records
     nothing and resolves from the markup; a site that matches more than one element where the reference recorded
     none still fails "one element matching". The control refusal still fails a frame row in a state a control is
     checked from or into. T: the existing frame-row scenarios, and `› a frame row on one element still needs one
     match` and `› a frame row is still refused where a control is checked`.
  6. **Nothing else changes.** With no `render` entry and no frame row that matches two or more rendered elements, the
     plan, the capture and `spec.json` of every committed board are what they were, byte for byte, and every
     existing `fidelity-harness.spec.ts` test passes unchanged. The diff touches only the scoped files. T: the
     AC5 scenarios above, and `› regen of the committed register is unchanged` (the plan of every committed board
     with no `render` entry and no list frame is what main plans); manual check that `git diff --stat origin/main`
     lists only the scoped files.
- **Report (not a change): the control refusal.** Why it exists, what exactly relaxing it for PRV-11's D28 would
  change, and a plant that the narrower rule still catches what the refusal guarded, for the owner's decision.
  Recorded in the PR description, not in code.

## Amendment (2026-12-08): zero-fold frame rows, and copy through display:contents

D28 still cannot pass on `work/list`. The card headings sit beside the preview frames, so the beside-key rule refuses
the row, and the filter controls are checked between states, so rule 1 refuses it too. The site is being changed in
parallel so that each preview box is exactly the size of the board's frame, which makes the fold zero. This amendment
narrows the two refusals to the case where a fold is possible, and fixes the site's copy reading as empty inside its
`md:contents` card wrapper. It replaces the design bullet "The refusal where a control is checked stays" for the
zero-fold case only. No tolerance changes.

- **Zero-fold exemption (`flatFrames`, `controlRefusal`).** For a section, state, width and theme, every frame row
  there must resolve to one shown element on each side (each frame of a list, PRV-46, counts as one), and for each:
  - the board and site boxes have exactly the same height, so the fold is 0;
  - the left edge, top edge and width are equal within a key's tolerance, as `compareFrames` already compares them;
  - no `control:` key is the frame, or is inside it, on either side;
  - the board's frame holds no key and is no key but a frame (CI fix, below).

  Where all of that holds, positions are compared unfolded. Rule 1 (the control refusal) and the beside-key rule
  (rule 2) do not apply, and the rows only leave out the frames' contents. A fold of any size, even 1 px, a frame
  that does not resolve, or a control inside a frame keeps both refusals exactly as before. The decision is made per
  capture, on that capture's measured frames.
- **Copy through `display: contents`.** `copyOf` reads through any element with `display: contents`. It skips that
  element's missing box and judges each child on its own. Before, only the capped-row reading did this; now the row
  copy, a frame row's copy without its frames, and the list readings do too.

**AC (amendment):**

7. **A zero-fold frame row is compared unfolded and takes no fold-only refusal.** These cases hold:
   - In a control state pair (All to Apps), D28's list frames have the board's boxes, and each card's heading and
     link are beside its frame. This passes in both states, and the control check passes too. A single frame with a
     key beside it and the same box on both sides also passes.
   - A site frame 1 px taller or 1 px shorter is refused by name, by rule 1 and by the beside-key rule.
   - Beside a zero-fold frame, a link moved 3 px fails its key check, and a filter that does not press fails the
     control check. Each is the only line reported.
   - A control inside a frame, on either side, is still refused by rule 1.
   - A heading beside a zero-fold frame that moves one pixel past the key tolerance (3 px) is reported. At the
     tolerance (2 px) it holds, as any key does.

   T: `fidelity-harness.spec.ts › PRV-46 zero-fold frame rows`:
   - `› a zero-fold frame beside a heading in a control state pair passes`
   - `› a zero-fold frame 1 px taller on the site is refused by name`
   - `› a moved control beside a zero-fold frame still fails its control check`
   - `› a control inside a zero-fold frame still fails`
   - `› a heading beside a zero-fold frame that moves is compared unfolded`
8. **Nothing changes outside the zero-fold case.** These cases are not flat: 1 px taller, 1 px shorter, 60 px
   taller, a frame 3 px off the board's left edge, and a control inside the frame. In each, the control refusal
   resolves exactly as the pre-amendment refusal did, failures and frames alike, and the rows are still refused
   without it. The tolerances are PRV-22's. T: `› no refusal or tolerance changes outside the zero-fold case`, and
   `› PRV-46 changes only scoped paths` (TOLERANCE against the PR base).
9. **copyOf reads through `display: contents`.** A card wrapped in one or two `display: contents` elements reads the
   same row copy and frame copy as the bare card. What is hidden inside the wrapper stays unread. No element in any
   committed board's markup computes `display: contents`, so no committed board's copy changes. T:
   `fidelity-harness.spec.ts › PRV-46 copy through display:contents › copyOf reads text inside display:contents` and
   `› no committed board has an element with display:contents`.

**Known gaps (amendment):**

- **The control check still reads the frames' contents** (writer, 2026-12-08). `compareControl` compares snapshots
  measured with the frames in, on both sides. Under the exemption, a change inside a site frame (a picture, a pressed
  element, a scroll) could therefore stand in for a change the board makes outside its frames. The row copy is safe:
  the per-state comparison checks it without the frames. Closing the gap would take site snapshots measured without
  the frames in an exempted state, which is a new in-page measure, and is not done here. On `work/list` the board's
  frames are neutral and the board shows no pictures, so only the filter's pressed state is checked, and the filter
  links are outside the frames.
- **A control is recognised by its key name** (`control:N`). A row's own named key is categorised as a frame, so a
  control element that a row names as a key would not count. No committed row names one.
- **The brief's "moves 1 px" heading plant.** A key's tolerance is 2 px (unchanged), so a 1 px move holds whether
  or not a frame row applies. The plant moves the heading one pixel past the tolerance instead.
- **`display: contents` is checked on the committed boards' markup only.** The canvas runtime is not in the repo, so
  the boards as the runtime renders them were not measured.

## Amendment (2026-12-09): diff-audit fixes, one-card lists and filtered cards

The diff audit at e23e463 returned NO-GO, and an end-to-end run of PRV-11 on this branch found two more gaps. Each
finding is fixed or refused here. A combination that no committed signed row needs is refused by name, never passed
in silence. No tolerance changes.

- **The drawn copy is compared exactly.** `render()` marks the element it draws. Regen records the key holding just
  that text as `rendered[].key`, which is not part of the stale comparison. The check compares that key's left edge and
  width with no tolerance (`drawnKeys`, `compareRow`'s `exact`). A drawn text that is no key of its own fails as
  `copy render <id>`.
- **Drawing changes only the text.** `render()` replaces the one text node holding the text, so every element inside
  the bearer stays. Text spread over more than one text node, or an element another row already drew, stops regen and
  names the row. `applyToReference` skips the copy rows the reference was drawn with, so no row is applied twice.
- **A list's frames must be apart.** At regen, every recorded frame's element and ancestors are compared, across all
  lists in the capture. A frame whose element holds another's stops regen, naming both `<id>.<n>` with their sections.
- **List pairing is per section.** The check keys each expanded frame's count by section and frame, so a row signed
  for two lists holds each to its own count.
- **Refused by name.** A list frame row in a state held in flight, a list frame row beside board motion in its
  section, and a list frame row with another frame row in the same section (as before). Regen also stops, naming the
  rows, when a held state would have rows drawn or left out.
- **`copyOf`.** Text directly inside a `display: contents` wrapper is read only if the wrapper is visible and the text
  renders. A wrapper is not a block boundary, so inline text across it reads as one word.
- **`sc-for` steps.** Only a top-level `>` step that is `sc-for` alone is dropped. Quoted values, attribute selectors
  and pseudo-class arguments are kept as written.
- **One-card lists (PRV-11 run).** A frame row whose board value has an `sc-for` step is recorded as a list at any
  length from one, so a filter that leaves one card still pairs it.
- **Filtered cards (PRV-11 run).** A list's frames, on the board and on the site, are only the matches that render,
  judged by the same visibility rule as keys. A card hidden by a filter is not a frame on either side.
- **Gates and register.** The committed-register and committed-markup checks and the scope check run only on PRV-46's
  own PR (`onPrv46`). The register header describes copy rendering, list frames and the zero-fold exemption.

**AC (amendment):**

10. **The drawn count line is compared exactly.** At 1440 and 390, the aligned site passes. Moving the count line
    1 px left reports `key <k> x`, and making it 1 px wider reports `key <k> width`. A drawn text in no key fails by
    row. T: `› PRV-46 signed copy rows at regen and frame rows on lists › a copy row renders the reference with the
    signed text at 1440` and `› … at 390`.
11. **Drawing changes only the text, once.** A picture inside the count line stays, so a site without it fails. Split
    text and a second draw of one element stop regen by row. A built value that holds the board text is not applied
    twice. T: `› a copy row draws only the text, and once`.
12. **Regen refuses nested frames and held-state edits by name.** T: `› a list's frames must be apart on the board`,
    `› a held state stops a capture that would draw or leave rows out, by row`, and `› a list frame row is refused held
    in flight and beside board motion`.
13. **The selector rewrite and the list rules.** T: `› the sc-for rewrite keeps the rest of the selector as written`,
    `› a list under a board loop is recorded at one frame`, `› a list counts only the frames that render`, and the
    updated `› frame rows on a list cannot hide a real difference` (a hidden frame is now one too few or one too
    many).
14. **`copyOf` through wrappers.** Hidden direct text is not read, inline text across a wrapper reads as one word, and
    frame copy is left out through nested wrappers. T: `› copyOf reads text inside display:contents`.
15. **End to end.** A copy of the fixture canvas signs a list frame row for two lists and a copy row for one count
    line. `boards:regen` records each list per section: two and three frames by default, one and two in the Live
    filter. The check then runs on the fixture site through the real filter, at 1440 and 390:
    - The aligned site passes.
    - A frame 1 px taller is refused by rule 1 (motion on) and by the beside-key rule (reduced motion).
    - The count line 1 px left or 1 px wider fails at each width.
    - A wider gap between the lists fails.
    - An extra card in the shorter list is held to that list's own count.
    - Unsigning the copy row is reported stale in every checked section.
    - A second frame row in the section, a held state, and board motion are each refused by name.

    T: `› PRV-46 list frames and a copy row through regen and the check › they go through regen and the check`.

**Known gaps (amendment):**

- **A list with no rendered match is not recorded.** The row then resolves from the committed markup, as a frame row
  always has, and the count against the site's list fails there. No committed state empties a signed list.
- **List frames beside board motion are refused, not bound.** Binding them would need motion ancestry recorded at
  regen. No committed work board records motion in `work/list`.
- **D28's phone board.** The board value does not match the phone board, which nests the frame one level deeper. That
  is a fix to the signed row and is with the owner. The harness is not changed to work around it.

## Amendment (2026-12-09, final pass): recheck fixes

The recheck at 0ee7866 left four items open, plus a note. Each one is fixed here or refused by name. No tolerance
changes.

- **The exact comparison binds to the element drawn.** Regen records a key only when the element `render()` edited
  is itself a key. An ancestor's key is never used, because its box does not move with the drawn text. Otherwise
  the row fails as `copy render <id>`. On the work boards and the site, the count line is a `<p>` holding only the
  count, so it is its own key and D31–D34 are unaffected.
- **A list frame row with a single frame row in another section of the same page is refused.** Regen records a
  list's board ancestry but not a single frame's. Every row involved is named, and those sections are compared
  without frames.
- **A selector list under `sc-for` is refused.** A board value with a top-level comma and an `sc-for` step is never
  recorded, and the check refuses it by row (`loopSelectorProblem`).
- **Exact diagnostics.** The top-edge and overlap plants now assert their exact lines. The check is also run for a
  copy row that was edited and for one that was newly signed.
- **The register header** now documents one-card lists under `sc-for`, visible-only matching, and both refusals.

**AC (amendment):**

16. **A drawn element that is not itself a key fails, by row.** An unkeyed span inside a keyed paragraph fails as
    `copy render D31` at 1440 and at 390. T: `› a copy row renders the reference with the signed text at 1440` and
    `› … at 390`.
17. **Mixed frame rows and selector lists are refused by name, end to end.** An edited copy row and a newly signed
    one are each reported stale in every section checked. T: `› PRV-46 list frames and a copy row through regen and
    the check › they go through regen and the check`, and `› the sc-for rewrite keeps the rest of the selector as
    written` (`loopSelectorProblem` and `listFramesFor`).
18. **Exact plant lines.** A frame moved 12 px down reports `frame D28.1 y` and the gap before it. Overlapping
    frames report the overlap line alone. T: `› frame rows on a list cannot hide a real difference`.

**Known gaps (amendment):**

- **A page cannot combine a list frame row with a single frame row in another section.** Recording a single frame's
  board ancestry at regen would lift this. No committed page signs both.

## Amendment (2026-12-09, CI fix): the control refusal holds for a frame with content

CI failed `› fidelity harness › against the fixture site › catches each kind of drift` ("control states"). The
fixture's gallery frame F1 folds nothing, so the zero-fold exemption lifted rule 1 there. But that frame is a
`figure` holding the photos the "Next photo" control changes. Rule 1 exists for exactly that case: nothing a frame
leaves out may be what a control changes. Folding nothing does not change this, because the frame's contents are
still left out. The exemption now also requires that the board's frame holds no key and is no key but a frame. On
the work boards the preview frame holds only an unkeyed "Preview to come" span, so D28 keeps the exemption. No
tolerance changes.

**AC (amendment):**

19. **Rule 1 holds for a frame holding a key, fold or no fold.** The gallery row refuses at both widths and both
    themes. A zero-fold list frame whose board frame holds a paragraph or a heading is refused by rule 1. T:
    `› fidelity harness › against the fixture site › catches each kind of drift`, and `› PRV-46 zero-fold frame rows
    › a zero-fold frame holding a board key still takes the control refusal`.
