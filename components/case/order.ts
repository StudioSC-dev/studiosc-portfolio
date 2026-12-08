import type { Project } from "@/types";

/** The board's Every project order, which the previous and next links walk. */
export const PROJECT_ORDER = [
  "tallyandtrace",
  "central-command",
  "portfolio-site",
  "fitness-rival",
] as const;

/**
 * The projects in the board's order, a project it does not name last in its
 * date order. Previous and next wrap at the ends.
 */
export function neighbours<T extends Pick<Project, "slug">>(
  projects: T[],
  slug: string
): { previous: T; next: T } | null {
  const rank = (p: T) => {
    const i = (PROJECT_ORDER as readonly string[]).indexOf(p.slug);
    return i === -1 ? PROJECT_ORDER.length : i;
  };
  const ordered = [...projects].sort((a, b) => rank(a) - rank(b));
  const at = ordered.findIndex((p) => p.slug === slug);
  if (at === -1 || ordered.length < 2) return null;
  return {
    previous: ordered[(at - 1 + ordered.length) % ordered.length],
    next: ordered[(at + 1) % ordered.length],
  };
}
