import { PROJECT_ORDER } from "@/components/case/order";
import { displayTitle } from "@/components/case/board-copy";
import { joinNames } from "@/components/case/body";
import type { ProjectStatus } from "@/lib/statuses";
import type { Project, ProjectImage } from "@/types";

/** Who built and who tested a project, as the Work board words it. */
export type Credit = "both" | "test" | "next";

/** What a project's row in the lists shows. */
export interface ListedProject {
  slug: string;
  name: string;
  status: ProjectStatus;
  summary: string;
  /** The stack line: "React, FastAPI and PostgreSQL". */
  stack: string;
  credit: Credit;
  /** The swatch and the empty frame's band; absent for an outlined swatch. */
  colour?: string;
  /** The preview: the lead, else the thumbnail, else none. */
  preview?: ProjectImage;
}

/** Each project's own colour, from the Work board's swatches. */
const COLOURS: Record<string, string> = {
  tallyandtrace: "var(--frag-tt-band)",
  "central-command": "var(--frag-cc-accent)",
  "portfolio-site": "var(--ink)",
  "fitness-rival": "var(--muted)",
};

/** The size a thumbnail is asked for: a 16 to 10 frame, drawn at most 11rem wide. */
const THUMBNAIL = { width: 352, height: 220 } as const;

const creditOf = (status: ProjectStatus): Credit =>
  status === "in-development"
    ? "next"
    : status === "tested-by-us"
      ? "test"
      : "both";

/**
 * The projects in the board's order, a project it does not name last in its
 * date order, each with what the lists draw.
 */
export function listProjects(projects: Project[]): ListedProject[] {
  const rank = (p: Project) => {
    const i = (PROJECT_ORDER as readonly string[]).indexOf(p.slug);
    return i === -1 ? PROJECT_ORDER.length : i;
  };
  return [...projects]
    .sort((a, b) => rank(a) - rank(b))
    .map((p) => {
      const name = displayTitle(p);
      return {
        slug: p.slug,
        name,
        status: p.status,
        summary: p.summary,
        stack: joinNames(p.builtWith),
        credit: creditOf(p.status),
        colour: COLOURS[p.slug],
        preview:
          p.lead ??
          (p.thumbnail
            ? {
                src: p.thumbnail,
                ...THUMBNAIL,
                alt: `A screenshot of ${name}`,
              }
            : undefined),
      };
    });
}
