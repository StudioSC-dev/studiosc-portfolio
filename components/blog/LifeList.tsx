import Link from "next/link";
import type { BlogPost } from "@/types";
import { postDate } from "./writing";

/**
 * "Off the clock": photo-led entries, two columns on desktop and one on a
 * phone. Each leads with its cover, then the date, the title and the summary.
 * The title link stretches over the whole entry, so any part of it opens the
 * post without a second link or tab stop.
 */
export default function LifeList({ posts }: { posts: BlogPost[] }) {
  return (
    <ul className="m-0 mt-6 grid list-none grid-cols-1 gap-8 p-0 md:mt-10 md:grid-cols-2 md:gap-x-12 md:gap-y-10">
      {posts.map((post) => (
        <li key={post.slug} className="min-w-0">
          <article
            aria-labelledby={`post-${post.slug}`}
            className="relative"
          >
            {post.cover && (
              // The cover is the committed file its frontmatter names, so the
              // plain element needs no loader. No srcset: only that file is
              // known to exist until the photo pipeline lists the variants it
              // writes (PRV-16).
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={post.cover.src}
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
                className="no-underline after:absolute after:inset-0 hover:text-muted"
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
