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
