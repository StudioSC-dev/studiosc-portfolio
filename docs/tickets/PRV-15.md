PRV-15
# Contact, for clients

**Planned:** Sonnet, S, wave 4

- **Goal:** The contact form is the clients' way in, but it uses Framer, vague labels and errors, and an
  "employment" option that no longer fits now that recruiters are sent to the profile pages. Make it a clear,
  clients-only form as drawn.
- **Depends on:** PRV-4, PRV-10.
- **Scope:**
  - **Files:** may touch only `components/contact/ContactForm.tsx`, `app/contact/page.tsx`,
    `app/api/contact/route.ts`, `lib/email.tsx`, the `service` type in `types/index.ts`,
    `e2e/contact-form.spec.ts`, `perf-baseline.json`, `docs/boards/sections.json` and `docs/boards/merged.json`.
    Edit the client and server Zod schemas in their existing files.
  - **Perf baseline:** after the change, record the measured first-load JavaScript values for all six budget routes in
    `perf-baseline.json` under `current`, update `measured_sha`, and preserve `original` (PRV-1's rule).
  - `ContactForm.tsx` with no Framer, sentence-case labels and error copy that says how to fix each error.
  - Build the form shown in `pages-contact-desktop.dc.html` and `pages-contact-phone.dc.html`: name, email, project
    description and the optional "What do you need?" radio group. Map "Build something new", "Test something you
    already have" and "Both" to the existing `full-stack`, `qa` and `full-cycle` API values. Remove `employment`
    from both schemas, the type and the route's email mapping. Accept an omitted service, company, budget and
    referral source. Render the selected client service with its board label in the enquiry email when supplied.
  - The recruiter note points to `/seth` and `/christine`.
  - The reply-time line is the board's copy: "We reply by email within 2 working days" (owner, 2026-11-20).
  - "employment" is dropped (default, §6 Q6).
  - Update `contact-form.spec.ts`.
- **AC:**
  1. Each visitor-facing control, including each service radio, has a visible label associated by `for` and `id`. The
     honeypot stays hidden and outside the tab order. T: `contact-form.spec.ts › labelled fields`.
  2. An empty submit shows actionable errors beside the required fields and focuses the first invalid field. A
     malformed email shows the board's email correction. Optional fields can be left blank, and invalid submits make
     zero POST requests. T: `contact-form.spec.ts › validation guides`.
  3. Submit valid name, email and project description through the browser once per service choice and once with no selection. For each submit, assert exactly one POST to `/api/contact` with the entered fields. Assert that "Build something new" sends `full-stack`, "Test something you already have" sends `qa`, "Both" sends `full-cycle`, and no selection omits `service`. Return a mocked success response and assert that the sent state appears. T: `contact-form.spec.ts › mocked send`.
  4. The recruiter note links to `/seth` and `/christine`, and the three board choices are the only visible service
     choices. T: `contact-form.spec.ts › clients only`. With email delivery stubbed, POST a valid name, email and project description to the real route for each current service value and with `service` omitted. Omit company, estimated budget and referral source in all four cases. Each request returns HTTP 200 and makes exactly one delivery call. Assert that the email contains the submitted enquiry and, when supplied, the corresponding board service label. An otherwise valid request with `service: "employment"` returns HTTP 400 with a service validation error and makes zero delivery calls. T: `contact-form.spec.ts › client enquiry API and email`.
  5. If the contact request fails, the form shows a retry instruction, keeps entered values, and lets the visitor
     submit again. T: `contact-form.spec.ts › failed send can be retried`.
  6. The `/contact` page and form are still on initial load. Zero `framer-motion` imports in
     `app/contact/page.tsx` and `components/contact/ContactForm.tsx`. T: `contact-form.spec.ts › still, no framer`.
  7. The diff against the PR base touches only the paths in this ticket's Files scope bullet. Any other path fails.
     Every URL in `e2e/fixtures/urls.json` at the PR base keeps its status (a 308 still leads to a 200) and its
     shared navigation links; routes that later tickets build may still answer 404. Compare the shared files against the PR base. In `types/index.ts`, only `ContactFormData.service` may change, and its union contains exactly `full-stack`, `qa` and `full-cycle`. In `docs/boards/sections.json`, only the `built` flags for this ticket's contact rows may change. In `docs/boards/merged.json`, the only change is adding `PRV-15` once. T: `contact-form.spec.ts ›
     changes stay within PRV-15 scope`.
  8. The rows this ticket builds (the `contact` rows in their empty, error and sent states) are marked `built` in
     `docs/boards/sections.json`, `PRV-15` is added to `docs/boards/merged.json`, and PRV-22's fidelity suite
     (`e2e/fidelity.spec.ts`) passes for those rows at 1440 and 390 in light and dark, including the applicable
     owner-accepted deviations. Fidelity covers the visual look only: layout, spacing, type, colour, copy, image
     frames, section order, visible motion and both themes. It does not cover demo behaviour or exact easing. A
     width that no board draws is skipped and listed in the PR for QA. T: `contact-form.spec.ts › PRV-15 fidelity
     rows`.
  9. Record fresh production measurements in `current` for all six budget routes defined by PRV-1, update
     `measured_sha`, and preserve `original` from the PR base. Pass PRV-1's inherited SHA binding and byte
     ceilings. T: `guards.spec.ts › JS within baseline`.
  10. A direct request with a missing required field or malformed email returns HTTP 400. An otherwise valid request with a filled honeypot returns HTTP 200. A rate-limited request returns HTTP 429. Each case makes zero delivery calls. T: `contact-form.spec.ts › contact API safeguards stay in place`.

## Amendment (orchestrator, 2026-12-05)

- **Scope test (AC7):** `contact-form.spec.ts › changes stay within PRV-15 scope` allows `docs/tickets/PRV-15.md` as well as the Files list.
- **Baseline path:** `perf-baseline.json` in the Files bullet and AC9 means `e2e/fixtures/perf-baseline.json`, and the scope test allows that path.
- **Board copy wins:** the company, budget and referral fields are dropped from the form (the schemas still accept them omitted). The recruiter note links "Seth's page" and "Christine's page" as drawn, with no email, and the old recruiter-note test goes. The error summary's count follows the actual number of errors.
- **Failed send:** the board draws no failed-send state, so the form shows one short sentence in the board's error voice, styled like its error summary. It is listed under Known gaps as undrawn copy.
- **AC4 and AC10:** `contact-form.spec.ts` imports the real `app/api/contact/route.ts` handler in-process, stubs `globalThis.fetch` to count calls to the Resend API and read the email body, and uses the in-memory limiter for the 429 case. `fetch` is restored after each test.
- **JS baseline:** the app change is committed first, measured at that SHA, then the baseline commit follows.

## Amendment (orchestrator, 2026-12-05, diff audit round 1)

- **No-script send (AC2 and AC5, with AC10 for the route):** the form has `method="post"` and `action="/api/contact"`, so a send before the page's script attaches, or with script off, never puts the enquiry in a URL. The route also takes form-encoded posts (the form's own field names: `name`, `email`, `need`, `message`, `website`), validates them like JSON, and answers with a small plain page (200, 400, 429 or 500), never a redirect. Tests: `a send without script keeps the enquiry out of the url` and `a form-encoded post is answered with a page, never a redirect`.
- **Server inputs:** `name` and `projectGoals` are trimmed before their minimums, as the form does.
- **AC9:** the named guard (`guards.spec › JS within baseline`) cannot be widened without leaving this ticket's Files list, so `contact-form.spec.ts › PRV-15 refreshes the JS baseline` requires the fixture to be remeasured by this PR (a new `measured_sha`, `original` unchanged, no route higher, at least one lower). `people.spec › JS baseline records measured bytes` holds each route to the bytes measured.
- **Sequence:** the last app commit is `4850669`; the baseline was measured at it and recorded in the commit after the test changes.

## Amendment (orchestrator, 2026-12-05, diff audit recheck)

- **Logs:** the route logs only a fixed event name and the error's `name`, never the error object, because a provider's message can echo the reply-to address. Test: `a failed form post answers in html, logs nothing typed, and keeps the words` captures console output from the route and asserts no typed value is in it.
- **Native retry:** a native post that fails (400, 429, 500) gets the page with the form again, filled with what the visitor typed (escaped for HTML), posting to the same place; values are never put in a URL. A success page carries no form. Tests: the same test, `a limited form post keeps the words too`, and `a failed native send keeps what was typed and stays out of the url` (script off, resubmits the same words).
- **AC5:** `failed send can be retried` asserts the retry sentence itself is visible and exact, not only its alert.
- **AC6:** `still, no framer` waits on the form carrying React's props (hydration), then keeps sampling, so a mount-time animation is caught.
- **AC10:** the burst mixes JSON and form posts with a form post as the sixth (429, HTML, no redirect, five deliveries); a failed delivery on a form post is HTML 500 and on JSON is JSON 500.
- **AC1:** the control inventory includes buttons, each control needs a name, and Send message must be the only button.

## Known gaps

- Undrawn copy, owner sees it in the PR: the failed-send message, "That didn't send. Check your connection and press Send message again.", styled like the board's error summary. The boards draw no failed-send state.
- AC4 and AC10 import the real `app/api/contact/route.ts` handler, but in a child process under `tsx`, not in the Playwright worker: Playwright's own JSX transform produces elements the email renderer cannot render. The child stubs `globalThis.fetch` for each request (counting every call the Resend client makes and reading the email body from it) and restores it afterwards; the 429 case uses the route's in-memory limiter, keyed by `x-forwarded-for`.
- The board's contact note appears twice in the DOM, one copy shown at each width, because the desktop board puts it under the lead and the phone board puts it after the form, and the fidelity harness compares DOM order.
- Fidelity choices, all from the boards: the three radios keep the browser's default font and black text (`[font:revert]`, `text-black`), as the board draws them with no font or colour set; the honeypot uses `hidden`; the error summary's links have no hover colour, because the summary opens under the pointer that pressed Send and the harness would read the hover colour as a drift.
- `lib/email.tsx` is untouched: the route passes the board's service label, "Not specified" when none is chosen, and "Not provided" for an omitted company, budget or referral source. `ContactFormData` keeps its other fields; only `service` changed (now optional).
- Server validation keeps its earlier minimums (name 2 characters, project description 10), and the form's messages match the board's copy for both.
- The perf baseline is `e2e/fixtures/perf-baseline.json` (see the amendments). `current` is now 227,478 bytes for `/` and `/about` and 234,670 for the other four routes (was 272,688 and 280,177), measured at `4850669`, and again at the merge `063f2f7` with the same bytes, because Holly adds no client script, the last app commit; `original` is unchanged. `/contact` is not a budget route, and the cause of the drop against main's recorded values was not isolated.
- Plants, each shown failing once against the proof and then reverted (logs in the writer's scratch folder, not committed):
  - UI and API, one combined run, every named test failing: the form's `method` and `action` removed (`a send without script keeps the enquiry out of the url`); the server's trims removed (`contact API safeguards stay in place`, whitespace-only values); an inline error hidden (`validation guides`) and the failed-send alert hidden (`failed send can be retried`); Resend sent to another base URL (`client enquiry API and email`); an unlabelled extra control (`labelled fields`); the phone recruiter note hidden (`clients only`); the form rendered only after mount (`still, no framer`, server HTML and no-script checks);
  - UI and API, a second run: `aria-describedby` dropped from the name field (`validation guides`); a validation response without its issues (`client enquiry API and email`); a 300 ms opacity animation after mount (`still, no framer`); the route answering a form post with a redirect (`a form-encoded post is answered with a page, never a redirect`);
  - the `contact-sent` state removed from the row in `sections.json`: `PRV-15 fidelity rows` fails;
  - an extra footer link on `/contact` only: `changes stay within PRV-15 scope` fails on that route's footer;
  - a commit that widens `ContactFormData.service` with `| number`: `changes stay within PRV-15 scope` fails;
  - a commit that restores main's `perf-baseline.json`: `PRV-15 refreshes the JS baseline` fails while the older guard would not;
  - `current` for `/` lowered by 10 percent (the first round): `guards.spec › JS within baseline` and `people.spec › JS baseline records measured bytes` both fail.
- Plants for the recheck round, each shown failing then reverted: the visitor's email added to the Resend error log (`a failed form post...`); the retry form dropped from the failure page (same test and `a failed native send...`); the retry sentence hidden inside a visible alert (`failed send can be retried`); an animation started 100 ms after mount (`still, no framer`); form posts exempted from the rate limiter (`contact API safeguards stay in place`); a form post's delivery failure answered with JSON (`a failed form post...`); an extra unnamed button (`labelled fields`).
- Proof run in PR mode against base `8467e44`, Chromium, at head `1b15ada`, after merging main (`e612936`, base for the last run, which adds Holly; the head after this note differs only in this ticket file): all fifteen `contact-form.spec.ts` tests, `holly.spec`, `fidelity.spec › built rows match the boards`, the three guards, `people.spec › JS baseline records measured bytes`, `range.spec › small client, LCP holds`, `real-plates.spec › static, phone-fit, small` and all of `profiles.spec` pass (profiles: 9 passed, 1 skipped, the PRV-10 scope test, which only runs on its own PR). The UI and API tests also pass in Firefox, WebKit and both mobile projects.
- One run of `PRV-15 fidelity rows` failed once on `contact-sent` at 390 in dark, where the harness's click on Send landed before the form hydrated, during a run that took 24 minutes under load; it passed on both reruns. The harness waits on no hydration signal; a pre-hydration click is lost with or without the post fallback.
- AC9: the named `guards.spec` check stays as it was, because changing it leaves this ticket's Files list; `PRV-15 refreshes the JS baseline` in `contact-form.spec.ts` is the new check (see the amendment).
