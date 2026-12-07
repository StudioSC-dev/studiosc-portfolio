import type { BlogPost } from "@/types";

/** The categories a case's "Writing about" counts: `technical` until PRV-14 renames it `work`. */
const WORK_CATEGORIES = new Set(["technical", "work"]);

export interface Writing {
  /** Up to three, newest first. */
  rows: BlogPost[];
  /** Every match, for "All n posts". */
  total: number;
}

/** The work posts about one project, newest first, and how many there are. */
export function writingAbout(posts: BlogPost[], slug: string): Writing {
  const matches = posts
    .filter(
      (post) =>
        post.projectSlug === slug && WORK_CATEGORIES.has(String(post.category))
    )
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  return { rows: matches.slice(0, 3), total: matches.length };
}
