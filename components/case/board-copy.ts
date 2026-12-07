/**
 * Where the Tally & Trace board's words differ from its MDX file, the board
 * wins (PRV-12): the title, the description's full stop, the Features list
 * without "Type Safety", the shortened Monitoring line and no opening line.
 * The MDX itself is untouched.
 */
export interface BoardCopy {
  title?: string;
  description?: string;
  /** Feature names the board does not list. */
  dropFeatures?: string[];
  /** Stack lines the board words differently, by label. */
  stack?: Record<string, string>;
  /** The board draws no opening line above "Why we built it". */
  dropIntro?: boolean;
}

export const BOARD_COPY: Record<string, BoardCopy> = {
  tallyandtrace: {
    title: "Tally & Trace",
    description:
      "A full-stack, type-safe financial management tool for personal and business finances.",
    dropFeatures: ["Type Safety"],
    stack: { Monitoring: "Sentry, production-only, PII scrubbed before send" },
    dropIntro: true,
  },
};

/** The title as the case and its neighbours' links show it. */
export function displayTitle(project: { slug: string; title: string }): string {
  return BOARD_COPY[project.slug]?.title ?? project.title;
}
