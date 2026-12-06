PRV-19
# CVs

**Planned:** Sonnet, S, wave 4

- **Goal:** The recruiter CV links stay hidden because the CV files are not on the site. Publish both cleaned CV
  PDFs and switch the links on, so the panels and person pages offer a download.
- **Depends on:** PRV-10.
- **Inputs received (owner, 2026-11-20):** both PDFs, with a city-only location and no street address: Christine's
  city-only version (final) and Seth's new CV. The orchestrator holds them, and the dispatch brief gives their
  location. Phone numbers and the personal emails stay. Metadata is still stripped to the title only, as below.
- **Files:** may touch only `public/cv/`, `scripts/pdf-clean.ts`, `content/people.ts` (the `ready` flags only),
  `package.json` and `package-lock.json` (the `pdf-lib` and `pdfjs-dist` devDependencies and their lockfile entries only), `e2e/cv.spec.ts`, and
  `docs/boards/merged.json`.
- **Scope:** commit `public/cv/seth.pdf` and `public/cv/christine.pdf`, and set `ready: true` for both. Before the
  commit, `scripts/pdf-clean.ts` (`pdf-lib`) loads each PDF with `updateMetadata: false`, removes the XMP
  metadata stream and every Info field except Title, and deletes the orphaned Info and XMP objects so they are
  not written back.
  `pdf-lib` is added as a devDependency for `scripts/pdf-clean.ts`, and `pdfjs-dist` for the spec.
- **AC:**
  1. Both `/cv/` URLs answer 200 with `application/pdf`. The local scenario compares `/cv/seth.pdf` with Seth's
     owner-supplied input and `/cv/christine.pdf` with Christine's owner-supplied input. It fails if the title, page
     count, or whitespace-normalized text on any corresponding page differs. Report filenames and pass or fail only. T: `cv.spec.ts › CVs served`.
  2. On the active new-home route and `/about`, each person's panel shows the board's "Download CV (PDF)" link. Both
     person pages show the same download label and a separate "The full history is in the CV." link. Every link
     points to that person's PDF, `/cv/seth.pdf` or `/cv/christine.pdf`. T: `cv.spec.ts › CV links appear`.
  3. Before the PDFs are committed, text is extracted from every page of both publication files and checked against
     the owner's private list, supplied through `PREFLIGHT_PRIVATE_LIST`. The local scenario fails if the list is
     missing, unreadable, or contains no nonblank literals, if extraction fails or any page yields no extractable
     text, or if any private-list literal matches. CI exercises the same checks with synthetic inputs covering a
     clean document, a matching literal, an empty list, and a multipage PDF with one page that yields no text. The PR records the local pass and the owner's 2026-11-20
     city-only confirmation. Output gives filenames and pass or fail, never extracted text or private literals.
     Phone numbers and personal emails remain. T: `cv.spec.ts › no street address`.
  4. Each publication PDF is inspected directly, decoding object streams while keeping unreferenced objects
     visible. The trailer's Info dictionary has exactly one key, `Title`. It fails if any source Info object
     survives as an orphan, any stored object has `/Type /Metadata`, or raw or decoded contents contain
     `<x:xmpmeta`. T: `cv.spec.ts › no PDF metadata`.
  5. The audited PR base and head are compared. Any path outside Files, or any change beyond the limits in Files and
     Scope, fails. Under `public/cv/` only `seth.pdf` and `christine.pdf` are added. In `content/people.ts` only the
     two CV `ready` flags change, to `true`. The package files change only for the two permitted devDependencies,
     and `docs/boards/merged.json` changes only by adding `PRV-19`.
     Every URL in `e2e/fixtures/urls.json` at the PR base keeps its status (a 308 still leads to a 200) and its
     shared navigation links, except that `/cv/seth.pdf` and `/cv/christine.pdf` now answer 200; routes that later
     tickets build may still answer 404. T: `cv.spec.ts › changes stay within PRV-19 scope`.
  6. PRV-19 builds no board row of its own. `PRV-19` is added to `docs/boards/merged.json`, which expires the "CV
     links hidden until PRV-19" deviation, and PRV-22's fidelity suite (`e2e/fidelity.spec.ts`) passes at 1440 and
     390 in light and dark for the built rows that carry the CV links, including `people` on `/preview/home` before PRV-11 or `/` after
     PRV-11, the shared panels on `/about`, and the `seth` and `christine` profile rows,, with the
     Download CV links visible. Fidelity covers the visual look only: layout, spacing, type, colour, copy, image
     frames, section order, visible motion and both themes. A width that no board draws is skipped and listed in
     the PR for QA. T: `cv.spec.ts › PRV-19 fidelity rows`.

## Amendment (orchestrator, 2026-12-05)

Written against main 8467e44, after PRV-10, PRV-37, PRV-1 and PRV-22 landed. The Files list and AC5 allow `docs/tickets/PRV-19.md`, plus the corrections below.

Orchestrator-approved corrections (mechanical, none changes what the ticket delivers):

- **Moved path.** The ticket's "Seth's CV" and "Christine's CV" are the owner's 2026-11-20 inputs, held by the orchestrator. `public/resumes/` no longer exists (PRV-10 removed both PDFs and redirects `/resumes/*-cv.pdf` to the person pages), so there is nothing to compare with there, and `public/cv/` is the only home.
- **PRV-10 tests that assume unready CVs.** `e2e/profiles.spec.ts › no stale CVs` asserts that the shipped build has both CVs unready, and its `cvFixture()` looks for the literal `ready: false`. Setting both flags to `true` is this ticket's job, so those two places change to follow the shipped state: the shipped build now shows both links on both profiles, and the fixture handles a base that is ready. The unready fixture cases stay and still assert that an unready profile keeps only the Highlights line's `/cv/` link. No other line of `e2e/profiles.spec.ts` changes. `e2e/profiles.spec.ts` therefore joins Files for those edits only.
- **Documents and fixtures.** `docs/boards/merged.json` already ends in `PRV-10`; `PRV-19` is appended last. D5 in `docs/boards/deviations.md` expires by that, with no edit to the register.
- **Test-name clash.** `e2e/people.spec.ts › CV hidden until ready` already guards "ready: false" only on PRV-8's own PR (it skips when the base holds `people.spec.ts`), so it needs no change.
- **Node.** CI runs Node 20, so `pdfjs-dist` is pinned to 4.10.38 (`engines` node >=20), not the 6.x line.
- **Local-only scenarios.** AC1's comparison with the owner's inputs and AC3's private-list check read local files (`PREFLIGHT_PRIVATE_LIST` and the two input PDFs, named by `CV_SOURCE_SETH` and `CV_SOURCE_CHRISTINE`). They run where `CI` is unset and fail there if an input is missing. In CI the same checks run against synthetic inputs, as AC3 says.
- **Seth's CV input (owner, 2026-12-05):** the downloadable CV is the 2026-12-05 general CV (Info cleaned to Title only per AC4; content unchanged). It replaces the 2026-11-20 file as `CV_SOURCE_SETH`; AC1's title, page count and per-page text comparison runs against the original file.

## Amendment (writer, after the Sol diff audit, 2026-12-05)

Mechanical corrections from the audit, none changing what the ticket delivers:

- **Pin.** `pdfjs-dist` is `4.10.38` exactly in `package.json` and the lockfile root (the amendment above already named that version; the caret range allowed a newer 4.x on a regenerated lock). `changes stay within PRV-19 scope` and the always-run `pdfjs-dist is pinned to the approved version` both check it.
- **Inspector.** AC4's inspection now scans the file's bytes, not the parser's latest view: every revision, every object-stream member, the decoded bytes of every stream. It also fails a file that stores superseded or unreachable objects (a bare number such as an old indirect `/Length` excepted, since it holds nothing to read) and a stream it cannot decode. `cleanPdf` drops every object the catalog and the new Info do not reach.
- **Preflight.** Text is extracted strictly (an object PDF.js cannot read fails the file), and the private list is also matched against every string stored in the file: the title, annotation text and link targets. A private list in UTF-16, with a byte-order mark or with a NUL byte is refused, as `scripts/privacy-scan.ts` refuses it.
- **Cleaner and inspector (second pass).** AC4's unreferenced-object check walks the parser's object graph from the trailer's Root and Info (references with their generations), with no exemption for a lone number. `cleanPdf` makes every stream's `/Length` direct before it prunes, so a source with indirect length objects leaves no orphan behind. Preflight fails a page that has an annotation with an appearance stream. The command reports a file as passing only after it is written, and `not written` when another file failed.
- **AC1 and AC5 (second pass).** The AC1 comparison parses with fixed messages (the library's text is never shown), each redirect hop in AC5 resolves against the URL that sent it, `e2e/profiles.spec.ts` is compared as the base plus the approved edits at their positions, and the fidelity test's plan is a function checked on a fixture with a later merged ticket and an undrawn width.
- **Output.** The command and the AC1 comparison print file names and fixed messages only: never a source path, a title, extracted text or a library's error text.
- **AC5.** The lockfile check also compares everything outside `packages`. `e2e/profiles.spec.ts` is compared line for line with the amendment's allowed edits. Shared navigation is compared on every HTML page in the URL fixture, and a 308 is followed to a 200.
- **AC6.** The fidelity test checks that `PRV-19` is in `merged.json` (the scope test pins that it is appended last), and lets the harness list a width no board draws as undrawn.
- **Harness test (2026-12-06).** `e2e/fidelity-harness.spec.ts` joins Files for one test, `expiry-stage variants hide only pending rows`. PRV-19 is the last expiring ticket in the register (D5), so once it is in `merged.json` no expiring ticket is pending and the test's `pairs > 0` found nothing to compare. The test now checks the live merged list for problems, then builds its pending scenario from the fixed pre-expiry list (`PRV30_PRE_EXPIRY_MERGED`), so it no longer depends on what is merged. No other line of the file changes.

## Plants (2026-12-05)

Each new check was shown failing against broken code, then the code was restored and the check passed.

- A preflight that never matches: `no street address` fails on `a matching literal fails` and `a literal split across a line break`.
- A cleaner that returns its input: `no PDF metadata` fails on the Author and Producer, orphaned Info and XMP cases.
- The raw 2026-12-05 input published as `seth.pdf` and Seth's CV as `christine.pdf`: `no PDF metadata` fails for `seth.pdf`, and `CVs served` fails for `christine.pdf` (text differs from her input).
- A private list naming "Makati City": `passes the owner's private list` fails for both PDFs.
- Christine's `ready` flag off: `CV links appear` (both routes, her profile, the people file), `changes stay within PRV-19 scope` and `PRV-19 fidelity rows` all fail.
- A stray file and a third PDF: `changes stay within PRV-19 scope` fails.
- `PRV-19` missing from `merged.json`: `changes stay within PRV-19 scope` and `PRV-19 fidelity rows` fail.

## Known gaps

- The owner's private list is not in the repo and was not available to the writer. The local scenarios (`CVs served` input comparison, `passes the owner's private list`) ran with a stand-in list of address fragments; the owner runs them against the real list.
- The orchestrator ran the local-only scenarios against the real private list on 2026-12-05 at 38acacd, with 14/14 passing. The audit-fix commits after that change the code those scenarios run (`scripts/pdf-clean.ts` and the AC1 and AC3 local tests), so they are rerun on the final head.
- The AC4 inspector reads stream dictionaries as text. XMP behind an indirect `/Filter` (a filter named by reference) or hidden by a legal PDF comment inside a stream dictionary is not found. The published files come from `cleanPdf`, which rewrites every object, and the two committed PDFs carry no such stream; a source built to hide XMP this way is out of scope here.
- PDF.js can silently discard an unreadable content stream (an invalid Flate stream on a page that also has readable text), so AC3's text check passes while that stream's text goes unchecked. Content streams are not validated separately. An annotation with an appearance stream does fail preflight, because its text cannot be read.
- Fidelity covers 1440 and 390 only; a width no board draws is skipped and listed as `undrawn (QA)` in the run's annotations.
