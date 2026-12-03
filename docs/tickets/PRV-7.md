PRV-7
# The lab demos

**Planned:** Sonnet, M, wave 3

- **Goal:** the Mobile, AI features and 3D & motion plates are empty shells. Give visitors working examples of
  those capabilities, clearly labelled as lab demos, while keeping demo JavaScript out of the initial page load.
- **Depends on:** PRV-5.
- **Scope:**
  - **`fragments/habit-tracker/`:** a phone frame with four habits, toggled with `aria-pressed`, and "n of 4
    done" in a polite live region.
  - **`fragments/form-helper/`:**
    - the customer message, and "Draft a reply" or "Draft again", alternating two scripts. The Range boards
      draw the same text for both (`ai.a` and `ai.b`), so Script A is the board's `ai.a` reply, and Script B is
      "Thanks for flagging the late invoices. I'll check what held them up and follow up with an update today.";
    - the stream is visual and `aria-hidden`; a polite region announces the full reply once it ends;
    - no network request.
  - **`fragments/turntable/`:**
    - a six-face CSS cube, `aria-hidden`;
    - it turns (14 s per turn) only while its plate is shown;
    - Pause and Play (`aria-pressed`);
    - still under reduced motion;
    - the description "A six-sided CSS cube that turns while this plate is open." and the caption "Pause the
      cube to hold its position, then play to resume the turn." (the one intended exception to "the board
      wins", §6 Q17). The owner approves Script B and these two strings in the PR as a separate owner step; the
      approval is not an automated check.
  - **Every lab plate:** the dashed "Lab demo" tag. At 1440, "Built with" names the technology actually used (it
    replaces the board's "[PLACEHOLDER]" value), and the lab line reads "Nobody's hired us for one of these yet.
    We built this so you don't have to take our word for it." At 390, the lab line reads "A lab demo. Nobody's
    hired us for one of these yet, so we built one anyway." and the phone layout omits the "Built with" row, as
    drawn. Both widths omit Status facts, credit lines and "[PLACEHOLDER]" markers. The "Lab demo: habit tracker"
    style strings in the boards are code comments, not copy, and are not rendered.
  - **Loading:** the plate shell (name, tag, Built with, lab line, caption) is server-rendered. The demo is
    mounted by a client boundary (`LabDemoMount`) only once its plate is first selected, through `next/dynamic`
    inside that client component, and it stays mounted after. The turntable turns only while its plate is
    selected.
  - **Content:** the Mobile, AI features and 3D & motion plates, filled in place in PRV-5's shell.
  - **Integration and edit boundary:** the diff stays inside `content/range.ts`, the lab wiring in
    `components/range/`, the three demo fragment directories and their peeks, `e2e/lab.spec.ts`, and the three lab
    interior rows in `docs/boards/sections.json` (marked `built`) and `docs/boards/merged.json` (this ticket's
    id), plus the allowed entries in `docs/boards/deviations.md`. Fidelity uses the inherited PRV-22 suite. For the desktop "Built with" replacements and both Q17
    turntable strings, use owner-accepted entries in `docs/boards/deviations.md` that match the exact values and
    affected states; if a seeded entry needs updating, the edit is limited to these PRV-7 entries. The shared navigation, the non-lab plates, the public home, the rollout flag and the JS budget are
    untouched.
- **AC:**
  1. The tabs read Dashboards, Finance, Mobile, AI features, 3D & motion, Sites, Testing. The words read
     dashboards, finance apps, mobile apps, AI features, 3D scenes, websites, test suites. Dashboards is picked on
     load. T: `lab.spec.ts › all seven categories`.
  2. Each of the four habits toggles on and off, updates its `aria-pressed` state, and updates the polite live
     region to the correct "n of 4 done" count, including 0 and 4. T: `lab.spec.ts › habit tracker`.
  3. "Draft a reply" visibly streams Script A word by word. On completion the control reads "Draft again". The
     next two activations visibly stream Script B and then Script A word by word. Each completed visible reply
     equals the full expected script. The visual stream is `aria-hidden`, and the polite region updates once per completed
     draft with its full exact text. Repeat activation during a stream leaves the current draft running.
     Drafting makes zero network requests, and under reduced motion the full reply shows immediately. T:
     `lab.spec.ts › form helper`.
  4. The six-face cube is `aria-hidden` and turns once every 14 seconds while selected and playing. Activating
     Pause sets `aria-pressed="true"`, changes the label to "Play" and holds the cube at its current angle.
     Activating Play sets `aria-pressed="false"`, changes the label to "Pause" and resumes rotation from that
     angle. Rotation stops when the plate is deselected, a paused cube
     stays paused on reselection, and reduced motion keeps the cube still. T: `lab.spec.ts › turntable`.
  5. All three lab plates match the tag, fact visibility, exact lab copy and omissions specified in Scope at 1440
     and 390. T: `lab.spec.ts › lab plates are honest`.
  6. With the flag off, the initial HTML for `/preview/home` contains each lab plate's name, tag, lab line and
     caption, and, at 1440, its Built with fact. On a fresh production page load, the initial HTML contains no
     interactive demo root, and no interactive demo root mounts before its plate is first selected. Track every
     JavaScript chunk containing lab demo code, including shared chunks. Each such chunk is first requested on
     selection of a plate that uses it, and that plate's demo mounts after the request. Switching away and back keeps the mounted demo and its state without another request for that
     chunk. In Chromium, first-load JS on `/` is at most 1.03 × the `/` `current` value in `perf-baseline.json`,
     using the PRV-1 budget measurement. T: `lab.spec.ts › demos load on pick`.
  7. The turntable description and caption equal the two strings in Scope, and contain neither "three.js" nor
     "would be". T: `lab.spec.ts › turntable copy describes the cube`.
  8. The Mobile, AI features and 3D & motion interior rows are marked `built` and map to their drawn board
     references at 1440 and 390 in light and dark. T: `lab.spec.ts › lab fidelity rows`. The inherited
     `e2e/fidelity.spec.ts` run must report a passing result for all three rows in all four width and theme
     combinations.
  9. The diff against the PR base touches only the files in the integration and edit boundary above, and the
     public home and the non-lab parts of `/preview/home` keep their rendered content and navigation behaviour.
     Relative to the PR base, `docs/boards/sections.json` changes only the three PRV-7 lab interior rows,
     `docs/boards/merged.json` adds only `PRV-7`, and any change to `docs/boards/deviations.md` is limited to the
     exact entries allowed in Scope. T: `lab.spec.ts › changes stay within PRV-7 scope`.

## Known gaps

- Script B and the two Q17 turntable strings are approved by the owner in the PR, not by an automated check; the PR diff auditor should confirm the approval is recorded and the strings match the Scope text exactly.

## Amendment (orchestrator, 2026-12-03)

- **Why:** merging main (PRV-5's squash, PRV-6, PRV-29/30, PRV-34 to PRV-36) into this branch showed four things
  the ACs didn't foresee.
  - Two inherited tests assume the lab interiors are not built. `range.spec.ts › the whole shell` checks every
    built interior as a real plate (exact title, credit, desktop description). In `fidelity-harness.spec.ts ›
    credit links deferred on the interiors until PRV-8`, the planted control picks a `+pre-D14` capture. Once
    PRV-7 merges, D14 expires, the check no longer plans that capture, and the plant goes unseen.
  - `real-plates.spec.ts › static, phone-fit, small` waits for every animation on the page to finish after each
    pick. The turntable's cube turns endlessly while its plate is open (AC4), so once the turntable demo has
    mounted the wait never settles and the test times out.
  - Merging PRV-8 (2026-12-04) showed a fifth: `people.spec.ts › credit lines link the people` requires a credit
    line on every plate that draws a figure. The lab plates draw their demo but carry no credit line: D19 signs the
    credit links for "Only the three with the line" (owner, 2026-12-02), and this ticket's Scope omits credit lines
    on both widths.
  - With PRV-6's ledger and the lab demos together, the Range's client JS is 8,317 bytes gzip, over the epic's
    8 KiB budget (`range.spec.ts › small client, LCP holds`, `real-plates.spec.ts › static, phone-fit, small`).
    The budget stays.
- **Change:**
  - In `e2e/range.spec.ts`, `the whole shell` checks only the non-lab plates' built interiors. A built lab interior
    is left to `lab.spec.ts`.
  - In `e2e/fidelity-harness.spec.ts`, `credit links deferred on the interiors until PRV-8` picks its planted key
    only from captures the check plans at the head's register.
  - In `e2e/real-plates.spec.ts`, `static, phone-fit, small` waits only on animations that end (an animation whose
    iterations are not `Infinity`).
  - In `e2e/people.spec.ts`, `credit lines link the people` checks that a lab plate (Mobile, AI features, 3D &
    motion) shows no credit line, then skips it for the link checks.
  - The trim stays inside PRV-7's own files and touches no PRV-6 file. The form helper's message, scripts and labels
    and the habit names now come from the plates' server modules as a `text` prop. The habit tracker's static
    status bar is a server component (`habit-tracker/StatusBar.tsx`), passed to the demo as `chrome`. The demos
    render the same markup. The Range's client JS is now 7,885 bytes gzip. Because the copy no longer sits in the
    demo chunks, `lab.spec.ts › demos load on pick` uses each demo's animation string as its chunk marker.
- **Owner signature 2026-12-03: P7-4 extended to the parent rows** (22 rows, P7-4w to P7-4z and P7-4aa to
  P7-4ar). The 3D plate's frame (`home/plate-3d`) and the Range (`home/range`) follow the interior's accepted
  height, in `tab-3d` and `tab-3d-rm`, at 1440 and 390, light and dark. Each row is one section, width and
  property, with the exact board and built values the check reported. No tolerance is widened, and the site does
  not change.
- **Loader (orchestrator, 2026-12-03):** the Loading scope's `next/dynamic` is replaced by what is built: a plain
  dynamic `import()` per demo, awaited in an effect behind the first-pick gate inside the `LabDemoMount` client
  component. `next/dynamic` suspends, and React holds a newly revealed Suspense boundary back about 300 ms, so the
  demo would show late. Visitor behaviour, the separate demo chunks and AC6 are unchanged.
- **Paused cube (diff audit, 2026-12-03):** a paused cube keeps its angle when its plate is closed and opened again.
  Closing the plate drops the cube's animation; the turntable remembers where the pause held it and starts the
  reopened turn there, still paused. T: `lab.spec.ts › turntable` (the transform matrix is unchanged on return
  while the button reads Play).
- **Owner approvals:** Script B approved as written by the owner on 2026-12-03. The two turntable strings (the
  description and the caption) were approved by the owner on 2026-11-27 (D1, P7-3).
- **AC9 extended:** besides the paths it lists, the diff may change `e2e/range.spec.ts`,
  `e2e/fidelity-harness.spec.ts`, `e2e/real-plates.spec.ts` and `e2e/people.spec.ts`, each by exactly the lines
  above. Each edit must sit
  inside its named test. The ticket keeps its whole text and may add this amendment after it, and
  `docs/boards/deviations.md` may add exactly the 22 parent rows above, right after P7-4v. T: `lab.spec.ts ›
  changes stay within PRV-7 scope` (extended, with planted controls: an extra added line, and a hunk moved out of
  its test).
- **Known gaps:**
  - This amendment was added after the ticket audit, under the orchestrator's decision, and was not
    ticket-audited; the diff audit covers it.
  - The demo copy now travels in the page's server payload rather than in the demo chunks. The demos still load
    and mount only on first pick, and no demo root is in the initial HTML (AC6).
  - Two of the parent rows, P7-4am and P7-4an (`home/range` at 1440, `gap peek-right to text:0` and
    `gap text:5 to control:7`), move by 18.2 px, not 20: the text keys at their ends shift 1.8 px, inside the key
    tolerance. They sign the exact values the check reported.
  - `range.spec.ts`'s `settle()` has the same wait on every animation and is left unchanged. It passes today
    because no range test settles while the turntable's plate is open; a future test that does would hang the
    same way.
  - `lab.spec.ts › form helper` checks that drafting makes no requests, at full and reduced motion, apart from
    framework traffic, which is only ever a GET or HEAD: Next's prefetch (the `Next-Router-Prefetch` header) of a
    route the page links to, a static font or stylesheet (the demos load none, as `demos load on pick` checks), and
    a first-load script chunk of the home route or a linked route, from the build's bundle stats. Planted controls
    are caught: a plain request, a prefetch-marked request to an unlinked route, the demo's own chunk, a POST to a
    static path, and a prefetch-marked POST to a linked route.
  - The build exposes no module-to-chunk inventory, only each route's first-load chunks. `lab.spec.ts › demos
    load on pick` therefore records request starts against the picks and checks that no chunk outside the first
    loads starts before the first pick; demo code inside a chunk is still found by its marker. Without that map,
    a shared chunk with no marker, fetched at the first pick but used only by a later plate's demo, cannot be
    attributed to the plate that uses it.
  - Demo state resets when the viewport crosses 768 px: the desktop and phone plates are separate blocks, each
    with its own demo, as with PRV-6's ledger sort. Within one layout it holds. A follow-up ticket keeps visitor
    state across the breakpoint for both.
