PRV-36
# Defer the plate credit links on the other three interiors (D19)

**Planned:** the orchestrator chose the model (no routing row): Opus, size S, a wave 2 fix like PRV-28. It blocks PRV-6's fidelity rows.

- **Goal:** each plate's credit line, "Built by Seth · Tested by Christine", ships as plain text until PRV-8 links the names (`#seth`, `#christine`; PRV-8 AC7).
  - The boards draw the names as anchors, so the reference counts them as two controls. PRV-28 deferred them for the Dashboards plate only (D15). On 2026-11-30 the owner ruled "Keep D15 as signed", so D15 can't grow.
  - On the PRV-6 merge head (989dae0), the Finance, Sites and Testing interiors show the credit line as plain text, as PRV-5's shared `Credit` in `components/range/Plate.tsx` intends. The reference still expects the two anchors, so every later control is compared with the wrong one:
    - `built rows match the boards` has 766 mismatches, and `PRV-6 fidelity rows` has 222;
    - every one is a control key, or a gap that touches a control;
    - for example, Finance control:0 expects Seth (x=54, 31 wide, weight 400) and gets "Read the case study" (x=0, 140 wide, weight 600).
  - A scratch copy that linked the names cleared every control and gap failure.
  - On 2026-12-02 the owner signed D19, "Only the three with the line": the same deferral for the Finance, Sites and Testing interiors.
  - The lab plates (Mobile, AI, 3D) draw no credit line, so D19 doesn't cover them.
  - This ticket records D19, adds the matching `later` entries and regenerates the range references. No site code changes.
- **Branch:** `seth/prv-36-credit-links-d19` from `origin/main` (2e6f4a3 when drafted). It lands on main before PRV-6 and PRV-7, which then merge main.
  - If PRV-5 reaches main first, rebase onto main and regenerate.
  - If this lands first, PRV-5 merges main and regenerates `range-phone.dc.html`.
  - Never hand-merge `spec.json` or `ref/`.
- **Depends on:** PRV-28 (D15 and the `unwrap` hide), PRV-29 (deterministic regen) and PRV-30 (expiry-stage variants), all on main.
- **Scope:**
  - `docs/boards/deviations.md`: one new row, D19, exactly as in AC1. No other row or prose changes.
  - `docs/boards/sections.json`: one `later` entry on each of the three interior rows, as in AC2. No other change.
  - `docs/boards/spec.json` and `docs/boards/ref/`: regenerated with `npm run boards:regen` and the pinned canvas runtime, for `range-light-desktop.dc.html`, `range-dark-desktop.dc.html` and `range-phone.dc.html` only. Never edit generated references by hand.
  - `e2e/fidelity-harness.spec.ts`: the scenarios below.
  - `docs/tickets/PRV-36.md`: this ticket.
  - Out of scope:
    - site code and board HTML;
    - `scripts/boards/`, `manifest.json`, `merged.json` and the tolerances;
    - D15, the Dashboards row and the lab interior rows.
- **Derived cells.** Each interior is drawn and compared in these states, the same at 1440 and 390, in light and dark. Sources: `rowStates` over the rows in `sections.json` on main (no state is width-limited), and the `spec.json` captures whose interior entry holds the Seth and Christine controls.

  | interior | states (each with its `-rm` variant) |
  |---|---|
  | `home/plate-finance-interior` | `tab-finance`, `plate-next` |
  | `home/plate-sites-interior` | `tab-sites` |
  | `home/plate-testing-interior` | `tab-testing`, `plate-prev` |

  - These are D11's cells.
  - No other capture on the three range boards records either anchor in these rows. The parent rows (`home/plate-*`, `home/range`) leave out the interior's elements, so their references count neither anchor.
  - "Built by" appears only in the Dashboards, Finance, Sites and Testing plates (light and dark desktop lines 161, 226, 367 and 395; phone lines 98, 145, 253 and 275).
- **AC:**
  1. **D19 as signed.** `deviations.md` has, after D16, exactly this row:

     ```
     | D19 | home/plate-finance-interior, home/plate-sites-interior, home/plate-testing-interior | tab-finance, tab-finance-rm, plate-next, plate-next-rm, tab-sites, tab-sites-rm, tab-testing, tab-testing-rm, plate-prev, plate-prev-rm | 1440, 390 | light, dark | `later` | `a[href="#seth"], a[href="#christine"]` | `text` | each plate's credit line ships as plain text until PRV-8 links the names (owner, 2026-12-02: "Only the three with the line") | owner, 2026-12-02 | PRV-8 |
     ```

     - `parseDeviations` reads D19 back with those cells, and `isAccepted` is true.
     - Its sections and states equal the derived-cells table.
     - Assert D19's signed cells and confirm that its expiry is PRV-8 before checking whether to skip. Fail on any other expiry value, including one that names an already merged ticket. Once PRV-8 is in `merged.json`, the scenario may skip its pending-stage checks. For the PRV-36 work audit, require PRV-8 to be absent from the PR base's `merged.json`.

     T: `fidelity-harness.spec.ts › D19 is the owner's signed credit-link row`.
  2. **The later entries.** Each of the three interior rows in `sections.json` gains exactly one `later` entry, equal to `home/plate-dashboards`': `{ "ticket": "PRV-8", "hide": [{ "selector": "a[href=\"#seth\"], a[href=\"#christine\"]", "mode": "unwrap" }] }`.
     - `laterSelector` and `laterBuilt` of each entry give D19's board and built cells, so D19 stands for all three.
     - With the three entries taken out, `sections.json` equals the PR base.

     T: the AC1 scenario.
  3. **Only those anchors, only in those sections.** For every capture key the regen adds with `D19` pending, compare it with its twin, the same key without `D19`:
     - For each interior, apply the credit comparison in its listed states from the Derived cells table, including `-rm`, at both widths and in both themes. Each of those entries loses the Seth and Christine control keys and the gaps that touch them. Its copy is identical (`Built by Seth · Tested by Christine` stays as text), and every other key is within tolerance.
     - Every other entry is byte-equal to its twin. This includes any entries for the three interiors outside their listed cells and `home/contact`, whose `#seth` and `#christine` anchors are still counted.
     - On a fixture site, before PRV-8 is in `merged.json`:
       - a Finance, Sites or Testing interior with the plain-text credit line passes;
       - one that links the names fails;
       - one that omits the credit line fails.

     T: `fidelity-harness.spec.ts › credit links deferred on the interiors until PRV-8`.
  4. **Expiry with PRV-8.** In a test copy of the register with PRV-8 added to `merged.json` (on top of PRV-4, PRV-5 and PRV-6):
     - the check reads the keys without `D19` (for example `light/tab-finance+pre-D14` at 1440 and `light/tab-finance` at 390);
     - those keys count Seth and Christine as controls again;
     - the fixture interior with `#seth` and `#christine` links passes, and the plain-text one fails;
     - `expiryStages` covers both stages, and `plannedCaptures` raises no "need different references" conflict.

     T: the AC3 scenario.
  5. **Dashboards and D15 unchanged.**
     - D15's row is byte-equal to the PR base, and so is `home/plate-dashboards` in `sections.json`.
     - Every `spec.json` capture entry and reference shot that existed at the PR base is byte-equal at the head.
     - The existing `credit links deferred until PRV-8` scenario passes unchanged.

     T: `fidelity-harness.spec.ts › D19 leaves Dashboards and D15 alone`.
  6. **Regeneration is exact, and only adds the expected keys.**
     - The writer runs `boards:regen` for the three range boards twice on a quiet host (nothing else holding the suite lock). The two runs are byte-identical in `spec.json` and every `ref/` file, and equal the committed tree.
     - The set of capture keys added is exactly what `plannedCaptures` adds once D19 and the three entries are in place. At main 2e6f4a3 that is 120 keys. No key is removed, renamed or changed.
     - The keys come from the register at the PR base, so the number moves if PRV-5 lands first. Any change beyond those added keys fails.
     - No board outside the three range boards changes.
     - The existing scenarios "runs from an empty cache, regenerates exactly, refuses a mismatched runtime" and "catches each kind of drift" pass.

     T: `fidelity-harness.spec.ts › D19 regenerates the range references exactly`.
  7. **PRV-6 passes once it merges this branch (scratch-merge proof).**
     - _Orchestrator amendment, 2026-12-03: the text below replaces "merge this branch's head into PRV-6 at 989dae0" and "resolve any conflict in generated files only by regen". A literal merge conflicts in seven files that main changed after PRV-6 branched, none of them in PRV-36's diff, so it can't isolate D19's effect. Sol's diff audit accepted this substitution._
     - In a scratch clone outside every worktree, check out PRV-6 at 989dae0 and log `git merge-tree --write-tree --name-only` of PRV-6 and this branch's head, which lists the merge's conflicts.
     - Apply exactly PRV-36's additions to PRV-6's tree: the D19 row in `deviations.md` and the three `later` entries in `sections.json`.
     - Run `boards:regen` for the three range boards there, with PRV-6's own scripts.
     - At that tree, PRV-6's checks below report zero failures, at 1440 and 390, in light and dark, including the `-rm` states:
       - `real-plates.spec.ts › PRV-6 fidelity rows`;
       - `fidelity.spec.ts › built rows match the boards`, narrowed with `FIDELITY_ONLY` to the three interior rows.
     - The proof doesn't touch PRV-6: the local PRV-6 worktree keeps HEAD 989dae0 and a clean `git status`, and the remote branch is unchanged.
     - The scenario runs only when `PRV36_SCRATCH_MERGE` names the PRV-6 commit, and skips in CI. The writer runs it and attaches the logs for the work audit.

     T: `fidelity-harness.spec.ts › PRV-6 passes its interior rows after merging D19`.
  8. **Scope.**
     - `git diff --name-only --no-renames <base>...<head>` lists only Scope paths.
     - In `deviations.md`, the only change is the added D19 line.
     - In `sections.json`, the only change is the three `later` entries.
     - `spec.json` and `ref/` change only as AC6 allows.
     - The check is exercised against an allowed fixture diff and against disallowed ones:
       - a changed D15 cell;
       - a `later` entry on `home/plate-dashboards` or on a lab interior row;
       - an edit to `scripts/boards/`;
       - an edit to a non-range board's reference.

     T: `fidelity-harness.spec.ts › PRV-36 changes only scoped paths`.

## Known gaps

- When the diagnosis ran PRV-6's rows on the scratch probe, `home/plate-testing-interior [tab-testing, 1440, dark]` once reported `tick-in` "does not run" 12 times. It appeared in neither the clean full-suite log nor the b2286ee run, and the probe didn't touch the ticks. It may be a load flake on the shared host.
  - If AC7 shows it, re-run once on a quiet host.
  - If it persists, report it to PRV-6. Don't suppress it here.
- The scratch-merge proof (AC7) runs only locally. CI checks the committed references only.

## Ticket audit

Sol ticket audit r1 (2026-12-02) returned GO-WITH-FIXES with two warnings: AC1's pre-skip rule, and AC3's out-of-cell entries. Both were applied word for word with Sol's replacement text. No second round was run, because the fixes are Sol's own wording.

## Amendment (orchestrator, 2026-12-02)

The regen showed two things the ACs didn't foresee. Both rulings below come from the orchestrator, after the writer reported the numbers.

- **Basis.** PRV-34 (0548b42) and PRV-5 (9804df4) reached main first, so this branch was rebased onto 9804df4 and regenerated there. D19 follows D17, which PRV-34 added, as the register's last row; it is still after D16 (AC1). At 9804df4 the planner adds 120 keys (AC6). Every number below is measured on the committed regen at 9804df4; the same numbers were measured on 2e6f4a3 first.
- **Determinism (AC6).** Two full regens of the three range boards from the head's archive differed only by the known opener `tab-sites` race (the PRV-29 and PRV-30 known gap). The phone board matched across both runs. A third dark desktop regen matched the second byte for byte. Two consecutive light desktop regens matched byte for byte (spec.json `b4833a15…b3f0`, ref/ manifest `e8481024…3b59`, 933 files). In the committed tree every opener `tab-sites` shot is main's own digest.

- **Re-filed shots (AC5, AC6).** Regen names each image after the first capture that draws it, so an identical image can move under a new D19 variant's name. This is the same ruling as for PRV-5.
  - "Unchanged" means each existing entry's digest and file bytes match the base.
  - A path may change only when the bytes are identical, and only to a name a D19 variant gives that same image.
  - The regen re-files 298 shots of existing keys in this way. It adds 120 keys, drops none, and changes no existing entry beyond its shot path.
- **Parent plate shots (AC3).** The rows whose shots draw an interior are `home/range` and the interior's plate (`home/plate-finance`, `home/plate-sites`, `home/plate-testing`). In D19's cells, their shots lose the two name underlines that the signed unwrap removes.
  - These entries equal their twin's in every field except `shot` and `shotSha`.
  - Their shot may differ from the twin's only at the credit underlines. At most 90 pixels may differ by more than 48 levels, all in one pixel row inside the interior's credit-line box, which is the reference's text key "Built by Seth · Tested by Christine" moved into the parent's shot.
  - Every other entry stays byte-equal.
  - Measured on the regen: 64 distinct variant and twin pairs across the three range boards. Every pair has exactly 90 pixels over 48 levels, in one row: the Seth (31 px) and Christine (59 px) underlines.
  - Across the shot, the rest is lossy WebP re-encoding noise below that level. It touches 8,642 to 105,093 pixels, or 1.4% to 20.5% of the shot.
  - 1px-shift control, on the light desktop Sites plate: shifting the twin by 1px in any direction raises the strong pixels from 90 to between 11,071 and 17,132. So nothing moved.
  - The scenario decodes both shots in Chromium and asserts this bound, with planted controls: a measured field changed, the credit box moved, and a different image.
