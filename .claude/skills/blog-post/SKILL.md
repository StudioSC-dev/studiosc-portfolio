---
name: blog-post
description: Turn the owner's notes and photos, or an epic or ticket, into a reviewed blog post pull request for studiosc.dev. Covers life posts and work posts, including the epic posts the estate rule requires. Use when the owner hands over notes or photos for a post, or asks for the blog post for an epic.
---

# Write a blog post

The owner writes a post by handing over notes and photos. There is no CMS. This skill does the rest, up to
a pull request the owner reads. It never merges.

Two kinds of post:

- **Life post** (`category: life`): notes and photos, with a gallery and a cover photo.
- **Work post** (`category: work`): drawn from an epic or ticket, including the epic posts the estate rule
  requires. Photos are optional.

Run everything from the repo root. The slug is lowercase words and dashes, never `work` or `life`, and it
names `content/blog/<slug>.mdx` and `public/blog/<slug>/`.

## 1. Input

Gather these before anything is written:

- the category, `life` or `work`;
- a few lines of notes, or for a work post the epic or ticket to draw from;
- photo paths, if any;
- an optional `projectSlug`, which must name a file in `content/projects/`;
- an optional publication date. Accept the date as given, even a backdated one, and write it as
  `YYYY-MM-DD`. Without one, use today.

A life post needs at least one photo. A work post may omit photos.

If anything material is missing, ask once, in a single message that lists everything missing. If anything is
still missing after that, stop before writing anything into the repo and say what is missing. Do not guess
a category, a photo or a fact.

## 2. Photos

Run this before anything else is written into the repo, and only when there are photos. A work post with no
photos skips this step.

```bash
npm run photos -- <slug> <photo-path>...
```

It reads the originals where they are, turns them upright, strips all metadata and writes the variants and a
manifest under `public/blog/<slug>/`. It prints a `<Gallery>` to paste. The originals never enter the repo.

Draft alt text and a caption for each photo by looking at it. Describe what is in the photo, in plain words.
The owner can edit them in the pull request. Never leave the `TODO` placeholders in.

If the command fails, stop before the draft is written. Report its message and the file it names. Do not work
around it.

## 3a. Draft a life post

Write `content/blog/<slug>.mdx`. Apply `voice-guide.md` in this directory to every sentence.

- Frontmatter: `title`, `description`, `date`, `author`, `category: "life"`, `projectSlug` only when given, and
  a `cover`.
- The `cover` is a processed photo, never an original: take `src`, `width` and `height` from its widest
  variant in `public/blog/<slug>/photos.json`, and `alt` from the drafted alt text.
- Put every processed photo in a `<Gallery>` of `<Photo src width height alt caption />`, as the photo command
  printed it, with the drafted alt text and captions filled in. Props are quoted strings.
- Use only facts from the notes. Invent nothing: no names, places, dates, prices or quotes the owner did not
  give.

## 3b. Draft a work post

Write `content/blog/<slug>.mdx`. Apply `voice-guide.md` in this directory to every sentence.

- Frontmatter: `title`, `description`, `date`, `author`, `category: "work"`, and `projectSlug` when given.
  A work post has no cover.
- Use only facts from the epic or ticket, and from the notes if any. Invent nothing: no numbers, outcomes or
  decisions that are not written there.
- If photos were given, they were processed in step 2. Put them in a `<Gallery>` the same way as a life post.
  A case screenshot already in `public/` is embedded as a `<Photo>` or a Markdown image with real alt text.
- Leave out private paths, hostnames, secrets and anything from another org. Pre-flight checks for these, but
  do not rely on it.

If a currency amount is unavoidable and made up, set `madeUpFigures: true` in the frontmatter. Otherwise write
no amounts.

## 4. Pre-flight

```bash
npm run preflight -- <slug> --dry-run
```

This is a script, never a judgment call. It prints one line per failure as `file:line: rule: message`. It
checks the frontmatter, the images, the alt text, the committed denylist, the owner's private list
(`PREFLIGHT_PRIVATE_LIST`, a file outside the repo; `--no-private-list` is the explicit CI mode and skips only
that check), currency amounts, and finally `npm run build`.

If pre-flight fails, stop before the hand-off. Fix the draft the lines point at, then run it again. Do not
edit a check, the denylist or the private list to make it pass. If two rounds do not converge, report the
lines and stop.

`--dry-run` is where a run for a test or a preview ends: it stops after pre-flight, before the branch, commit,
push or pull request.

## 5. Hand-off

After pre-flight passes on a normal run, run the same command without `--dry-run`:

```bash
npm run preflight -- <slug>
```

It repeats pre-flight, then stages only the draft and its photos, makes the branch `seth/post-<slug>`, makes
a one-line lowercase commit with no body and no attribution, pushes it, and runs `gh pr create` asking for the
owner's read. When `madeUpFigures` is true, the pull request body lists every amount.

The skill never merges, auto-merges or approves the pull request. Give the owner the pull request link and
stop.
