import type { PostCategory } from "@/lib/posts-schema";
import type { BlogPost } from "@/types";

/** The two views of the writing, as the Writing boards draw them. */
export interface WritingView {
  category: PostCategory;
  href: string;
  /** The view's name: its link, its h1 and its back link. */
  title: string;
  lead: string;
}

export const WRITING_VIEWS: Record<PostCategory, WritingView> = {
  work: {
    category: "work",
    href: "/blog/work",
    title: "How we build",
    lead: "Notes from the projects on this page",
  },
  life: {
    category: "life",
    href: "/blog/life",
    title: "Off the clock",
    lead: "Trips, food, Holly, and whatever we got up to lately",
  },
};

/** Both views, in board order. */
export const WRITING_NAV: readonly WritingView[] = [
  WRITING_VIEWS.work,
  WRITING_VIEWS.life,
];

/** The project filter's values: "all", a project slug, or the posts with no project. */
export type ProjectFilter =
  | "all"
  | "tallyandtrace"
  | "central-command"
  | "portfolio-site"
  | "workflow";

/** The filter buttons, in board order. */
export const PROJECT_FILTERS: readonly {
  value: ProjectFilter;
  label: string;
}[] = [
  { value: "all", label: "All" },
  { value: "tallyandtrace", label: "Tally & Trace" },
  { value: "central-command", label: "Central Command" },
  { value: "portfolio-site", label: "This site" },
  { value: "workflow", label: "Our workflow" },
];

/** A project's name as the Writing boards print it. */
const PROJECT_NAMES: Record<string, string> = {
  tallyandtrace: "Tally & Trace",
  "central-command": "Central Command",
  "portfolio-site": "StudioSC Portfolio",
};

export function projectName(slug: string, fallback = slug): string {
  return PROJECT_NAMES[slug] ?? fallback;
}

/** The filter a post falls under: its project, or "workflow" without one. */
export function filterOf(post: { projectSlug?: string }): string {
  return post.projectSlug ?? "workflow";
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** `2026-11-19` as "19 Nov 2026" (short) or "19 November 2026" (long), whatever the locale. */
export function postDate(iso: string, style: "short" | "long"): string {
  const [year, month, day] = iso.split("-").map(Number);
  const name = MONTHS[month - 1];
  return `${day} ${style === "short" ? name.slice(0, 3) : name} ${year}`;
}

/** The post's older and newer neighbours within its own view (the list is newest first). */
export function neighbours(posts: readonly BlogPost[], slug: string) {
  const at = posts.findIndex((post) => post.slug === slug);
  return {
    older: at >= 0 ? (posts[at + 1] ?? null) : null,
    newer: at > 0 ? posts[at - 1] : null,
  };
}

/** The anchor id for a heading: lowercase words joined by dashes. */
export function headingId(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
