# fidelity harness: a rows-omitted deviation kind

**Planned:** Opus, S

- **Goal:** The boards for `home/work` and `work/list` draw 10 projects. Six of them are marked `"sample": true` in
  the board script's `projects` data (Clinic Booking, Web App QA Retainer, Shop Inventory, Field Companion, Ops
  Reporting, Launch Site), and the site ships only the four real ones. The kinds `rows` and `rows-capped` cover a site
  that draws more rows than the board. No kind covers a site that draws fewer. This ticket adds `rows-omitted`: a
  signed row leaves the board's marked rows out of the reference, and the rest of the section is compared as usual.
  The owner's drafted rows D29 and D30 use it (PRV-11's deviation draft).
- **Depends on:** nothing merged-pending. Start from main.
- **Design:**
  - The board value reads `` `<selector>` where `<marker>` is true ``. The selector is a row selector on the board,
    scoped to the row's section. The marker is a boolean field of the board script's row data, and `sample` is the
    only known marker. The built value is `absent`.
  - The rows are left out when `boards:regen` renders the reference, as signed `copy` rows with an `omit` entry
    already leave out their element. The board's own layout closes the space, so the kept rows, the section's height
    and the gap lines below need no adjusting.
  - A row's data entry is the one object in the board's script that holds an `href` and the marker, and whose path
    the row's links name. Rows are matched by path, the way `rows` matches posts by path.
  - The count line stays with separate `copy` rows (D31–D34 as drafted). The kind does one thing, and each count
    text the site shows is signed exactly. Reading "the real count" inside the kind would mean inferring a count
    line's format and total from board-specific text.
- **Scope:**
  - **Files:** may touch only `scripts/boards/plan.ts`, `scripts/boards/capture.ts`, `scripts/boards/inpage.js`,
    `scripts/boards/check.ts`, `scripts/boards-regen.ts` (the kinds' definition and application),
    `e2e/fidelity-harness.spec.ts` (the scenarios below), the kind's entry in `docs/boards/deviations.md`'s header
    list, and `docs/tickets/PRV-43.md`.
  - No deviation rows: D28–D34 are not added here. No board HTML, `sections.json`, `manifest.json`, `spec.json`,
    `ref/` or `merged.json` changes. The tolerances and the existing kinds stay as they are.
- **AC:**
  1. **It drops exactly the rows it names.** For a signed `rows-omitted` row, in each section, state, width and theme
     the row names, the reference leaves out exactly the board rows that its selector matches and whose data entry
     holds the marker, along with their space. The section's other rows, and the same marker in another section,
     stay in the reference. The rest of the section is still compared row by row: a site that ships only the kept
     rows passes, and the same pages fail without the row. T: `fidelity-harness.spec.ts › a rows-omitted row drops
     the board's marked rows`.
  2. **Scope, signature and expiry.** The row applies only in the sections, states, widths and themes it names. An
     unsigned row, or one whose `expires` ticket is in `merged.json`, does not apply. These are the rules every other
     kind follows. Its unmerged `expires` ticket counts among regen's expiry stages, as a `later` row's and an
     omitting `copy` row's do. So two stages that need one reference rendered differently stop the plan, as they do
     for those rows. T: `fidelity-harness.spec.ts › a rows-omitted row applies only where it is signed`.
  3. **It cannot hide a real difference.** A built row that differs from a kept board row still fails. A board row
     whose entry does not hold the marker is never left out, even when the selector matches it. If a matched row
     links to no data entry, or to more than one, regen stops and names the row. So does a selector that matches no
     row. T: `fidelity-harness.spec.ts › a rows-omitted row cannot hide a real difference`.
  4. **Malformed rows are rejected.** A row with no selector, an unknown marker or a built value other than
     `absent` applies nowhere. As with a `rows` or `frame` row that cannot resolve, the check reports a failure
     naming the row in each section, state, width and theme it names, and compares the section as if nothing were
     signed. T: `fidelity-harness.spec.ts › a malformed rows-omitted row is rejected`.
  5. **Nothing else changes.** Every existing `fidelity-harness.spec.ts` test passes unchanged. With no
     `rows-omitted` row in the register, the plan of every committed board is what it was. The diff touches only
     the scoped files. T: the full `fidelity-harness.spec.ts` run in PR mode, and the AC2 scenario's check of the
     committed register's plans; manual check that `git diff --stat origin/main` lists only the scoped files.
