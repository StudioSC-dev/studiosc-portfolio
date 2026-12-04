import Link from "next/link";
import type { PostCategory } from "@/lib/posts-schema";
import { WRITING_NAV } from "./writing";

/**
 * The two view links, "How we build" and "Off the clock": the only view
 * switch. The current view is a filled pill with `aria-current`.
 */
export default function WritingNav({ current }: { current: PostCategory }) {
  return (
    <nav aria-label="Writing" className="flex flex-wrap gap-2">
      {WRITING_NAV.map((view) => {
        const here = view.category === current;
        return (
          <Link
            key={view.href}
            href={view.href}
            aria-current={here ? "page" : undefined}
            className={`box-border inline-flex min-h-11 items-center rounded-pill border border-ink px-4 text-small font-semibold no-underline hover:text-muted ${
              here ? "bg-ink text-gallery" : "bg-transparent text-ink"
            }`}
          >
            {view.title}
          </Link>
        );
      })}
    </nav>
  );
}
