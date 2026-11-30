import Link from "next/link";
import type { BlogPost } from "@/types";
import { postDate } from "./writing";

/** A cover's widths: the variants scripts/photos/core.ts writes beside the widest one. */
const COVER_WIDTHS = [400, 800, 1200] as const;

/** The srcset of a cover whose `src` is its widest `<name>-<width>.webp`. */
export function coverSrcSet(src: string, width: number): string {
  const widths = COVER_WIDTHS.filter((w) => w <= width);
  return widths
    .map((w) => `${src.replace(/-\d+\.webp$/, `-${w}.webp`)} ${w}w`)
    .join(", ");
}

/**
 * "Off the clock": photo-led entries, two columns on desktop and one on a
 * phone. Each leads with its cover, then the date, the title and the summary.
 */
export default function LifeList({ posts }: { posts: BlogPost[] }) {
  return (
    <ul className="m-0 mt-6 grid list-none grid-cols-1 gap-8 p-0 md:mt-10 md:grid-cols-2 md:gap-x-12 md:gap-y-10">
      {posts.map((post) => (
        <li key={post.slug} className="min-w-0">
          <article aria-labelledby={`post-${post.slug}`}>
            {post.cover && (
              // The cover is a committed variant under public/blog/, sized by
              // the frontmatter, so the plain element needs no loader.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={post.cover.src}
                srcSet={coverSrcSet(post.cover.src, post.cover.width)}
                sizes="(min-width: 768px) 540px, 100vw"
                alt={post.cover.alt}
                width={post.cover.width}
                height={post.cover.height}
                className="box-border block aspect-[3/2] h-auto w-full rounded-photo border border-rule bg-peek object-cover"
              />
            )}
            <p className="m-0 mt-4 text-[0.875rem] leading-5 text-muted tabular-nums">
              {postDate(post.date, "long")}
            </p>
            <h2
              id={`post-${post.slug}`}
              className="m-0 mt-1 text-[1.375rem] leading-[1.875rem] font-semibold tracking-[-0.015em] md:text-[1.75rem] md:leading-9"
            >
              <Link
                href={`/blog/${post.slug}`}
                className="no-underline hover:text-muted"
              >
                {post.title}
              </Link>
            </h2>
            <p className="m-0 mt-1.5 text-muted">{post.description}</p>
          </article>
        </li>
      ))}
    </ul>
  );
}
