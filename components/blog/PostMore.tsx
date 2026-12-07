import Link from "next/link";
import type { BlogPost } from "@/types";
import type { WritingView } from "./writing";

function Arrow({ direction }: { direction: "back" | "forward" }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 20 20"
      fill="none"
      className="flex-none"
    >
      <path
        d={
          direction === "back"
            ? "M16 10H4M9 5L4 10L9 15"
            : "M4 10H16M11 5L16 10L11 15"
        }
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export { Arrow };

const TITLE =
  "mt-1 block font-display text-[1.25rem] leading-7 font-semibold tracking-[-0.01em] md:text-[1.5rem] md:leading-8";

/**
 * Older and newer post within the post's own view, and the way back to the
 * view's list. A missing neighbour leaves its place empty: an empty cell,
 * which on the phone is the row the board draws (pages-post-life-phone).
 */
export default function PostMore({
  view,
  older,
  newer,
  boardSection,
}: {
  view: WritingView;
  older: BlogPost | null;
  newer: BlogPost | null;
  boardSection: string;
}) {
  return (
    <nav
      aria-label="More posts"
      data-board-section={boardSection}
      className="px-4 pt-12 md:mx-auto md:box-content md:max-w-page md:px-10 md:pt-20"
    >
      <div className="grid grid-cols-1 gap-5 border-t-2 border-ink pt-5 md:grid-cols-2 md:gap-12">
        {older && (
          <Link
            href={`/blog/${older.slug}`}
            className="block text-left no-underline"
          >
            <span className="flex items-center justify-start gap-1.5 text-[0.875rem] leading-5 text-muted">
              <Arrow direction="back" />
              Older post
            </span>
            <span className={TITLE}>{older.title}</span>
          </Link>
        )}
        {!older && <div />}
        {newer && (
          <Link
            href={`/blog/${newer.slug}`}
            className="block text-left no-underline md:col-start-2 md:text-right"
          >
            <span className="flex items-center justify-start gap-1.5 text-[0.875rem] leading-5 text-muted md:justify-end">
              Newer post
              <Arrow direction="forward" />
            </span>
            <span className={TITLE}>{newer.title}</span>
          </Link>
        )}
        {!newer && <div />}
      </div>
      <p className="m-0 mt-6 md:mt-8">
        <Link
          href={view.href}
          className="inline-flex min-h-11 items-center gap-1.5 font-semibold underline decoration-1 underline-offset-[0.2em] hover:text-muted"
        >
          <Arrow direction="back" />
          {`All of ${view.title}`}
        </Link>
      </p>
    </nav>
  );
}
