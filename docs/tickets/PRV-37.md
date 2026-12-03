PRV-37
# Keep the photo manifest out of the client bundle

**Planned:** the orchestrator chose the model (no routing row): Opus, size S, a wave 3 fix after PRV-8. It blocks PRV-7.

- **Goal:** visitors should not download the photo manifest. PRV-8 made `lib/image-loader.ts` the site-wide `next/image` loader (`next.config.ts` `images.loaderFile`). It imports `scripts/photos/manifest.json`, so every page that renders `next/image` ships the loader and the whole manifest in its client JavaScript.
  - On main 9ab60ad, the Range's shared client chunk on `/preview/home` is 8,015 B gzip, 177 B under the 8,192 B budget that `range.spec › small client, LCP holds` and `real-plates.spec › static, phone-fit, small` enforce.
  - PRV-7's on-pick demo chunks (3,217 B) then take the page to 11,636 B, so PRV-7 cannot merge.
  - The budget stays at 8,192 B (owner ruling, 2026-11-27). Raising it is out of scope.
  - The fix makes every visible image render exactly as it does now, while the manifest's data and the variant-selection code stay on the server (build time).
- **Branch:** `seth/prv-37-photo-manifest-server` from `origin/main` (9ab60ad). It lands before PRV-7, which then merges main.
- **Depends on:** PRV-8 (on main).
- **Scope:**
  - `lib/image-loader.ts`, `components/people/TwoOfUs.tsx`, and any other component that renders a local `/img/` photo through `next/image`, only as needed to resolve local photo variants on the server. One option is `getImageProps()` in a server component, or a plain `<img srcset>` built from the manifest at render. The writer picks and records the choice in the ticket's Notes.
  - `next.config.ts`, only if the loader wiring has to change.
  - `e2e/people.spec.ts` (PRV-8's tests, only where a test asserts the old wiring and not visitor behaviour; each such change is listed in Notes with the reason) and one new spec, `e2e/photo-bundle.spec.ts`.
  - `e2e/fixtures/perf-baseline.json`: rebound or lowered only, never raised.
  - `docs/tickets/PRV-37.md`: this ticket.
  - Out of scope: the 8,192 B budget, the board files (`docs/boards/**`), the photo files and `scripts/photos/manifest.json`'s content, PRV-7's code, and Cloudinary behaviour.
- **AC:**
  1. **No manifest in client JS.** On `/preview/home`, `/about`, `/seth` (if present on main) and every route in `e2e/fixtures/urls.json` that renders a photo, no client JavaScript the page loads at 1440 or 390 contains any manifest variant path (for example `/img/` plus a variant file name from `scripts/photos/manifest.json`) or the manifest's source keys. The check reads the actual responses the browser receives.
     - The same scenario checks that no client chunk the production build emits, lazy-loaded chunks included, contains the local variant-selection code (the loader's `/img/` branch and its variant lookup), not only the manifest data.
     - The routes include a representative URL for each `next/image` caller on main: `app/blog/[slug]/page.tsx`, `app/work/[slug]/page.tsx`, `components/home/ProjectCard.tsx` and `components/people/TwoOfUs.tsx`. Notes lists any URL added beyond the routes named above. AC2 uses the same list.
     - The same scenario also scans every client JavaScript chunk the production build emits, lazy-loaded chunks included, for the manifest variant paths and source keys.
     - Planted controls: a client component that imports the manifest is caught, and so is one that imports the variant lookup. The manifest control is also caught when it sits only in a lazy-loaded chunk the browser doesn't request during the route checks.
     T: `photo-bundle.spec.ts › no photo manifest in client js`.
  2. **Same pictures for visitors.** For every route in AC1, at 1440 and 390 and at DPR 1 and 2, each `img` has the same `src`, `srcset`, `sizes`, `width`, `height` and `alt` as on the PR base. No request goes to `/_next/image`.
     T: `photo-bundle.spec.ts › images render as before`, comparing against a build of the PR base.
  3. **Unsupported sources still fail the build.** A local photo with no committed variants, and a remote image off the studio's Cloudinary uploads, each still make `npm run build` exit non-zero, naming the source. PRV-8's AC8 scenario passes unchanged, or with a Notes-listed change that keeps both failures.
     T: `people.spec.ts › loader selects variants and rejects unsupported sources`.
  4. **Smaller client bundle.** The Range's initial client JavaScript on `/preview/home` (the same measurement `range.spec › small client, LCP holds` uses, before any tab is picked) is at least 2,500 B gzip smaller than on the PR base, and the two budget tests pass.
     - In a verification checkout of PRV-37 merged with the PRV-7 branch head (seth/prv-7-lab-demos), `range.spec › small client, LCP holds` and `real-plates.spec › static, phone-fit, small` both pass at the unchanged 8,192 B cap, counting the JS loaded after every tab pick. Notes records the PRV-7 commit tested and the measured bytes. If they can't pass, the writer stops and reports before the PR. `guards › JS within baseline` passes; `perf-baseline.json` bytes are never raised.
     T: `photo-bundle.spec.ts › initial range js shrinks`, `range.spec › small client, LCP holds`, `real-plates.spec › static, phone-fit, small`, `guards.spec.ts › JS within baseline`.
  5. **Nothing else changed.** The diff against the PR base touches only the Scope paths. Every PRV-8 test in `people.spec.ts` passes. Every fidelity row PRV-8 introduced passes in its scenario.
     T: `photo-bundle.spec.ts › changes stay within scope`, `people.spec.ts` (all), `people.spec.ts › PRV-8 fidelity rows`, `fidelity.spec.ts › built rows match the boards`.
- **Notes:** (the writer fills these in: the approach, and any PRV-8 test change with its reason)
- **Known gaps:** the ticket audit stopped after 2 rounds (portfolio cap, owner 2026-11-24). Round 2's one warning (the manifest in unrequested lazy chunks) is applied in AC1. Nothing is left open.
