# StudioSC Portfolio — Claude Code Guide

## Project Summary

StudioSC is a duo software studio (Seth builds, Christine breaks). This portfolio is the public face: project case studies, a technical/non-technical blog, and a contact form. It is a static-first Next.js site — no database, no auth, content lives in MDX files committed to git.

**Live site:** https://studiosc.dev

---

## Tech Stack

| Layer     | Technology                                  |
| --------- | ------------------------------------------- |
| Framework | Next.js 16 (App Router)                     |
| Language  | TypeScript 5                                |
| Styling   | Tailwind CSS v4 + `@tailwindcss/typography` |
| Content   | MDX via `next-mdx-remote` + `gray-matter`   |
| Forms     | React Hook Form + Zod                       |
| Email     | Resend + React Email                        |
| Analytics | Vercel Analytics and Speed Insights         |
| Testing   | Playwright, 5 projects: 3 desktop, 2 mobile |
| CI        | GitHub Actions                              |
| Hosting   | Vercel (auto-deploy on push to `main`)      |

---

## Directory Map

```
app/                                  Next.js App Router
  layout.tsx                          Root layout: fonts, theme script, Vercel Analytics and Speed Insights
  globals.css                         Design tokens, palettes, keyframes
  fonts/                              Self-hosted font files with their licences
  page.tsx                            Home page
  about/                              /about
  seth/                               /seth, Seth's profile page
  christine/                          /christine, Christine's profile page
  contact/                            /contact
  not-found.tsx                       The 404 page
  privacy/
    hermes-personal-assistant/        Privacy page for the Hermes personal assistant
  api/
    contact/                          Contact form POST handler (Resend, rate limited)
    count/                            Outcome counter endpoint (beacon, counts only)
  work/                               /work, the project list
    [slug]/                           /work/[slug], one project case study
  blog/
    work/                             /blog/work, the work posts list
    life/                             /blog/life, the life posts list
    [slug]/                           /blog/[slug], one post (work or life)
components/
  layout/                             Header, Footer, nav, page header, menu route handler
  home/                               ContactCall, ProjectList, RangeHome, Writing
  blog/                               PostTeaser, PostMore, WorkList, LifeList, WritingPage, WritingNav, Mermaid
  case/                               Case study template: CaseTemplate, Header, Images, Sections
  work/                               Work index: WorkIndex, ProjectRow, Preview
  gallery/                            Gallery and PostGallery for post and profile photos
  people/                             TwoOfUs and the click counter
  profile/                            Profile and Photo for the /seth and /christine pages
  range/                              The Range home: plates, switch and the per-project fragments
  holly/                              Holly, the studio dog
  contact/                            ContactForm
  ui/                                 Shared primitives: CtaLink, FilterGroup, StatusText, ThemeToggle
content/
  blog/                               MDX blog posts
  projects/                           MDX project case studies
  people.ts                           The two people: copy, links and CV readiness
  range.ts                            Range categories, plates and fragment ids
  holly.ts                            Holly's copy and prints
lib/
  mdx.ts                              Reads and validates posts and projects
  posts-schema.ts                     Zod schema for post frontmatter
  projects-schema.ts                  Zod schema for project frontmatter
  statuses.ts                         The fixed set of project statuses
  outcomes.ts                         Outcome counters (Upstash Redis)
  rate-limit.ts                       Contact form rate limit
  email.tsx                           React Email contact template
  image-loader.ts                     Serves local photos from their committed variants
  cloudinary-loader.ts                next/image loader for the studio's Cloudinary account
  utils.ts                            cn() helper, reading time, date format
types/
  index.ts                            ContactFormData, BlogPost, SkillGroup, Person, ProjectImage, ProjectShot, Project
scripts/
  photos/                             The photo command (cli.ts) and its variant writer
  post-preflight.ts                   Post pre-flight checks and hand-off
  privacy-scan.ts                     Pre-push privacy scan
  boards-staged.ts                    Staged-file runner that skips the byte-exact board trees
  boards-regen.ts                     Regenerates the board references
.claude/
  skills/blog-post/                   SKILL.md and voice-guide.md for writing a post
.husky/                               pre-commit and pre-push hooks
.github/
  workflows/ci.yml                    CI: lint, type-check, format check, five test lanes, build, deploy
docs/
  boards/                             Signed design boards, their reference shots, spec.json and deviations.md; the fidelity tests compare the site against them
  tickets/                            One file per ticket of the PRV revamp epic, plus the PRV.md checklist
  perf/                               Committed performance measurements (JSON) and screenshots from the revamp, read by e2e specs
  design-system.md                    The design system, quoted from the boards
  provenance/                         How the published case study images were made
e2e/                                  Playwright specs, fixtures and support code (see Test layout)
public/
  blog/                               Post photos: public/blog/<slug>/ holds WebP variants and photos.json
  work/                               Project case study images
  img/                                Site photos: people and Holly
  cv/
    seth.pdf                          Seth's CV
    christine.pdf                     Christine's CV
```

---

## Content Schemas

### Blog post frontmatter (`content/blog/*.mdx`)

```yaml
title: "Cafes We Visited This Year"
description: "Some of the cafes we visited this year, from La Union to Makati, Alabang, Pasig and Intramuros."
date: "2026-11-30"
author: "Seth"
category: "life" # "work" or "life"
cover: # required on a life post
  src: "/blog/coffee-and-cafes/coffee-04-1600.webp"
  width: 1600
  height: 900
  alt: "The two of us sitting on the concrete steps outside the cafe with our iced coffees"
```

`postFrontmatterSchema` in `lib/posts-schema.ts` decides what is valid; the schema wins where this guide differs. It rejects unknown keys, so a leftover key fails the build instead of being ignored.

- `title`, `description`: required strings, nonempty after trimming.
- `date`: required. It must be a real calendar date written `YYYY-MM-DD`. Quote it.
- `author`: required string, nonempty after trimming. It has no default.
- `category`: required, `work` or `life`. A work post is drawn from an epic or ticket. A life post is notes and photos.
- `projectSlug`: optional string of lowercase words and dashes. It must name an existing project, that is a file `content/projects/<projectSlug>.mdx`, or the build fails.
- `madeUpFigures`: optional boolean. Set it to `true` only when a post has made-up currency amounts. Pre-flight rejects an amount otherwise.
- `cover`: optional object in the schema, required when `category` is `life`. The schema also accepts a valid cover on a `work` post, but as an authoring rule a work post omits it. A life post's cover is a processed variant from that post's own `photos.json` under `/blog/<slug>/`, never an original. Copy `src`, `width` and `height` from the chosen photo's widest variant and write descriptive `alt` text. `src` must be a `/blog/<slug>/<name>-<width>.webp` path under the post's own slug, `width` and `height` must be positive integers, and `alt` must be nonempty after trimming.
- The slug is the file name: lowercase words and dashes, never `work` or `life`.

### Project frontmatter (`content/projects/*.mdx`)

```yaml
title: "Tally And Trace"
description: "A full-stack, type-safe financial management tool for personal and business finances"
date: "2026-01-15"
tags: ["React", "FastAPI", "TypeScript"]
status: "in-qa" # live | in-qa | in-development | tested-by-us
summary: "Money app for a household and a small business"
builtWith: ["React", "FastAPI", "PostgreSQL"]
```

`projectFrontmatterSchema` in `lib/projects-schema.ts` decides what is valid; the schema wins where this guide differs. It rejects unknown keys, so a leftover key fails the build instead of being ignored. The values for `status` live in `lib/statuses.ts`.

- Required: `title`, `description` and `date` (strings), `tags` (a list of strings), `status`, `summary` and `builtWith`.
- `status`: one of `live`, `in-qa`, `in-development` or `tested-by-us`.
- `summary`: a string of 1 to 80 characters.
- `builtWith`: a list of one to three nonempty strings.
- Optional: `thumbnail` (a string), `runsOn` (a list of one to three nonempty strings when present), `lead` (an image object), `screenshots` (a list of screenshot objects), `githubUrl` and `liveUrl` (strings).
- `lead`: one image object. `screenshots`: at most three entries. Each image needs nonempty `src` and `alt` strings and positive integer `width` and `height`. Each screenshot also needs a nonempty `caption`.
- `githubUrl` and `liveUrl`: strings. Both reject links to the obsolete `github.com/studiosc` account; ours is `StudioSC-dev`.

### Technical diagrams — Mermaid

Add a diagram to any blog post or project page with a **fenced `mermaid` code block** — no image uploads needed:

````mdx
```mermaid
flowchart TD
    A[User submits form] --> B{Zod validation}
    B -- valid --> C[POST /api/contact]
    B -- invalid --> D[Show field errors]
    C --> E[Resend sends email]
```
````

> **Important — use the fenced code block above, NOT `<Mermaid chart={`...`} />`.**
> `next-mdx-remote/rsc` strips MDX expressions (`{...}`), so the `chart={...}`
> prop never reaches the component. The `pre` mapping in `app/blog/[slug]/page.tsx`
> and `app/work/[slug]/page.tsx` detects `language-mermaid` code blocks and renders
> them via `components/blog/Mermaid.tsx`. Tip: quote node labels that contain spaces
> or punctuation, e.g. `A["First-party OAuth · PKCE"]`.

Supported diagram types: flowchart, sequenceDiagram, erDiagram, classDiagram, stateDiagram, gantt, pie, gitGraph.
See [mermaid.js.org](https://mermaid.js.org/intro/) for full syntax reference.

Rendered with dark theme to match the site. Available in both `/blog/[slug]` and `/work/[slug]` pages.

### Post body and images

A post body is MDX. Photos go in a `<Gallery>` of `<Photo src width height alt caption />`, exactly as `npm run photos` prints it, with quoted string props. The site renders `<Photo>` only from the post's own processed variants. A Markdown image `![alt](url)` is only for an image already on the studio's Cloudinary account, with real alt text; the site renders no other Markdown image. A life post needs at least one photo and a cover. A work post has no cover, and photos or screenshots are optional. See the Photo pipeline and Blog-post workflow sections.

---

## Key Commands

Each command is a script in `package.json`; the script wins where this list differs.

```bash
npm run dev           # local dev server (http://localhost:3000)
npm run build         # CV check (scripts/check-cv.ts), then production build
npm run start         # serve the production build
npm run lint          # ESLint
npm run type-check    # tsc --noEmit
npm run format        # Prettier (write)
npm run test:e2e      # Playwright headless (builds and starts the app itself)
npm run test:e2e:ui   # Playwright interactive UI
npm run boards:regen  # regenerate docs/boards/ref and spec.json (the only way to change them)
npm run outcomes      # print the outcome table for one UTC month
npm run photos        # process post photos: npm run photos -- <slug> <photo-path>...
npm run preflight     # validate a drafted post, then hand it off (branch, commit, push, PR); `-- <slug> --dry-run` only checks
```

---

## Photo pipeline

Run from the repo root:

```bash
npm run photos -- <slug> <photo-path>...
```

It reads each original where it is, so originals stay outside the repo. It turns each photo upright, strips all metadata, and writes WebP variants and a `photos.json` manifest under `public/blog/<slug>/`. It prints a `<Gallery>` to paste into the post. Every output is checked for leftover metadata before it is kept, and the final variants and manifest are not published unless every photo passes. While it runs, the command holds a lock file and writes temporary variants first. A work post's case screenshots go through the same command.

The command is [`scripts/photos/cli.ts`](scripts/photos/cli.ts). It wins where this summary differs.

---

## Blog-post workflow

The owner hands over notes and photos, or an epic or ticket. There is no CMS. The workflow ends in a pull request the owner reads and merges; it never merges.

- Apply the privacy rules in the skill before any photo is processed or any sentence is drafted.
- A life post requires at least one photo. A work post without photos or screenshots skips photo processing. If photo processing fails, stop before drafting.
- Draft `content/blog/<slug>.mdx` using the voice guide, before running preflight.
- Check a draft with `npm run preflight -- <slug> --dry-run`. A successful dry run stops after the checks and before creating a branch, committing, pushing, or opening a pull request.
- Hand off with `npm run preflight -- <slug>`. A failed preflight stops the handoff. A successful handoff ends with a pull request for the owner to review and merge.
- For both preflight commands, `PREFLIGHT_PRIVATE_LIST` must name a readable private-list file outside the repo.

Sources of truth: [`.claude/skills/blog-post/SKILL.md`](.claude/skills/blog-post/SKILL.md) for the steps and privacy rules, [`.claude/skills/blog-post/voice-guide.md`](.claude/skills/blog-post/voice-guide.md) for the voice, and [`scripts/post-preflight.ts`](scripts/post-preflight.ts) for the checks and handoff. They win where this summary differs.

---

## Test layout and CI lanes

Playwright reads its specs from `./e2e` and runs five projects: three desktop (`chromium`, `firefox`, `webkit`) and two mobile (`Mobile Chrome`, `Mobile Safari`). It builds and starts the production app itself (`npm run build`, then `npm run start`), so the suite exercises a local production build with its configured headers. It does not set `VERCEL`, so the HSTS and CSP `upgrade-insecure-requests` headers that `next.config.ts` adds only on Vercel are not present in tests. The port is `E2E_PORT`, default `3000`. Playwright always wants a fresh server, so an occupied port fails the run instead of reusing the server there.

```bash
E2E_PORT=3100 npx playwright test e2e/navigation.spec.ts --project=chromium
```

`e2e/` is split three ways:

- Specs: the `*.spec.ts` files at the top of `e2e/`.
- `e2e/fixtures/`: data, images, fixture posts and the fidelity harness config and server. `e2e/fixtures/fidelity/canvas/` holds board exports kept byte for byte.
- `e2e/support/`: shared helpers the specs import (page, git, perf and denylist helpers, and similar).

CI runs the suite in five lanes, one runner each. Plain sharding would leave most of the run time in one runner, because nearly all of it is in the `chromium` project and much of that is `fidelity-harness.spec.ts`. Each lane is a filter:

| Lane | Tests                                                    | Shard |
| ---- | -------------------------------------------------------- | ----- |
| 1    | `chromium`, only `fidelity-harness.spec.ts`              | 1/2   |
| 2    | `chromium`, only `fidelity-harness.spec.ts`              | 2/2   |
| 3    | `chromium`, everything except `fidelity-harness.spec.ts` | 1/2   |
| 4    | `chromium`, everything except `fidelity-harness.spec.ts` | 2/2   |
| 5    | `firefox`, `webkit`, `Mobile Chrome` and `Mobile Safari` | none  |

The aggregate check named `test` requires all five lanes to pass. It also verifies that the lanes' test lists together hold every test of the suite exactly once, so a new project or spec that no lane picks up fails CI. The workflow is `.github/workflows/ci.yml`; it wins where this summary differs.

---

## Git hooks (Husky)

### Hook overview

- Pre-commit runs staged linting, formatting, and the image metadata check, as set in [`.lintstagedrc.json`](.lintstagedrc.json) and run by [`.husky/pre-commit`](.husky/pre-commit). ESLint and Prettier run through `scripts/boards-staged.ts`, which skips `docs/boards/` and `e2e/fixtures/fidelity/canvas/` to keep those files byte for byte. A formatter does not run when no other file is staged.
- Pre-push, [`.husky/pre-push`](.husky/pre-push), runs the privacy scan, [`scripts/privacy-scan.ts`](scripts/privacy-scan.ts), on newly reachable commits. It refuses the push on a hit or when the scan cannot complete. A content hit names the commit, file, line and rule. A filename hit names the commit, the path and the rule. Neither shows the matched value.
- `PREFLIGHT_PRIVATE_LIST` must name a readable private-list file outside the repo for pre-push, as it must for the preflight commands. Without it the scan cannot complete and the push is refused.

The linked files win where this overview differs.

### Expected pre-commit backup

In a repository with an existing commit, the pre-commit hook has lint-staged create a backup stash before it runs the tasks on the staged files. Its output then includes `Backed up original state in git stash`, followed by the stash's short hash. This is expected: do not treat it as an error and do not drop the stash by hand.

The hook keeps the backup on purpose. If a task fails, lint-staged uses the stash to restore the original state automatically. Enabling `--no-stash` would turn off both the backup and that automatic rollback on task failure, so the hook does not use it.

---

## Cloud Services Registry

| Service                                   | Purpose                                                                         | Auth                                                          | Notes                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Vercel**                                | Hosting & deployment                                                            | GitHub OAuth + `VERCEL_TOKEN`                                 | **Production branch is `main`, always.** Production deploys are CI-gated (see the GitHub Actions row) — Vercel's automatic Git deploys for `main` should be disabled in the project's Git settings to avoid double-deploys. Preview deploys on other branches/PRs still use Vercel's native Git integration. No `vercel.json` needed.                                                                                         |
| **Resend**                                | Contact form email → `hello@studiosc.dev`                                       | `RESEND_API_KEY`                                              | Required for sending contact email: the contact route answers with an error when it is unset. Set in `.env.local` and in Vercel env vars.                                                                                                                                                                                                                                                                                     |
| **Upstash Redis**                         | Contact form rate limiting and outcome counters                                 | `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`       | Set both together. Contact rate limiting (`lib/rate-limit.ts`) falls back to an in-memory limiter when Upstash is unconfigured or its request fails. Outcome counters (`lib/outcomes.ts`) write nothing when Upstash is unconfigured, unless the non-production in-memory test store is explicitly selected (`OUTCOMES_STORE=memory`, refused when `VERCEL_ENV` is `production`).                                             |
| **Cloudinary**                            | Image hosting for media already on the studio's account                         | URL-based (no auth needed for reads)                          | Account: `dg0t8ipwi`. New blog photos and work-post screenshots go through `npm run photos`, not Cloudinary. Markdown image embeds in a post are only for media already hosted on the studio's account.                                                                                                                                                                                                                       |
| **Plausible Analytics**                   | Site traffic analytics                                                          | `NEXT_PUBLIC_PLAUSIBLE_DOMAIN` env var                        | The Plausible script renders only when `NEXT_PUBLIC_PLAUSIBLE_DOMAIN` is set (for example `studiosc.dev`), in `app/layout.tsx`. No code changes needed.                                                                                                                                                                                                                                                                       |
| **Vercel Web Analytics / Speed Insights** | Traffic + performance metrics                                                   | None (auto via `@vercel/analytics`, `@vercel/speed-insights`) | Rendered as `<Analytics />` and `<SpeedInsights />` in `app/layout.tsx`. Enable Web Analytics in the Vercel dashboard's Analytics tab and Speed Insights in its Speed Insights tab; each starts collecting after the next deployment. No code changes needed.                                                                                                                                                                 |
| **GitHub Actions**                        | CI: lint, type-check, format check, E2E tests, build, **and production deploy** | `RESEND_API_KEY` (optional), `VERCEL_TOKEN` GitHub secrets    | Runs on push/PR to `main` and `develop`. Production deploys run only on pushes to `main`, after the `lint-and-type-check` job, all five Playwright lanes, the aggregate `test` check and the build pass. `lint-and-type-check` runs ESLint, TypeScript and Prettier's formatting check. `RESEND_API_KEY` is an optional build secret with a fallback to a dummy value. `VERCEL_TOKEN` is the deploy token for the Vercel CLI. |

### Environment variables

```bash
# .env.local (never commit)
RESEND_API_KEY=re_...         # required to send contact email

# Optional (Vercel dashboard)
NEXT_PUBLIC_SITE_URL=https://studiosc.dev   # optional; falls back to https://studiosc.dev
NEXT_PUBLIC_PLAUSIBLE_DOMAIN=studiosc.dev   # optional; only for Plausible, renders its script

# Redis (both together; set them to enable Upstash)
UPSTASH_REDIS_REST_URL=...
UPSTASH_REDIS_REST_TOKEN=...
```

### GitHub Actions secrets

```bash
RESEND_API_KEY       # optional build secret; the build falls back to a dummy value
VERCEL_TOKEN         # deploy token, generate at vercel.com/account/tokens
```

---

## Handoff Protocol

At the end of every Claude Code session, create or overwrite `HANDOFF.md` in the project root with:

- **What changed** — files edited/created
- **Why** — context behind the changes
- **Status** — complete / in-progress
- **Next steps** — actionable TODOs

`HANDOFF.md` is ephemeral — it gets overwritten each session so it always reflects the current state. Read it at the start of every session.

**Audits (manual sessions):** plan and PR audits and merge gates follow the machine-wide audit policy in the harness plugin (`/harness:audit`, explained in the plugin's `docs/audit-autonomy.md`).
