import { z } from "zod";

/** The two views of the writing: work posts and life posts. */
export const POST_CATEGORIES = ["work", "life"] as const;
export type PostCategory = (typeof POST_CATEGORIES)[number];

/** Slugs that would collide with the `/blog/work` and `/blog/life` lists. */
export const RESERVED_POST_SLUGS: readonly string[] = POST_CATEGORIES;

/** A post slug is lowercase words and dashes, so it can never leave `content/blog/`. */
export const POST_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A real calendar date written `YYYY-MM-DD`. */
function isIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** YAML turns an unquoted date into a Date: read it back as the date written. */
const isoDate = z.preprocess(
  (value) =>
    value instanceof Date && !Number.isNaN(value.getTime())
      ? value.toISOString().slice(0, 10)
      : value,
  z.string().refine(isIsoDate, { message: "must be a date, YYYY-MM-DD" })
);

const text = z.string().trim().min(1, { message: "must not be empty" });

/** A life post's cover photo: a processed variant under `public/blog/<slug>/`. */
export const coverSchema = z.strictObject({
  src: z.string().regex(/^\/blog\/[a-z0-9-]+\/[a-z0-9-]+-\d+\.webp$/, {
    message: "must be a /blog/<slug>/<name>-<width>.webp path",
  }),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  alt: text,
});

export type PostCover = z.infer<typeof coverSchema>;

/**
 * Post frontmatter. Strict, so a leftover key fails instead of being ignored.
 * A life post needs a cover; whether `projectSlug` names a real project is
 * checked by the loader, which knows the projects.
 */
export const postFrontmatterSchema = z
  .strictObject({
    title: text,
    description: text,
    date: isoDate,
    author: text,
    category: z.enum(POST_CATEGORIES),
    projectSlug: z.string().regex(POST_SLUG).optional(),
    madeUpFigures: z.boolean().optional(),
    cover: coverSchema.optional(),
  })
  .superRefine((post, ctx) => {
    if (post.category === "life" && !post.cover) {
      ctx.addIssue({
        code: "custom",
        path: ["cover"],
        message: "is required on a life post",
      });
    }
  });

export type PostFrontmatter = z.infer<typeof postFrontmatterSchema>;
