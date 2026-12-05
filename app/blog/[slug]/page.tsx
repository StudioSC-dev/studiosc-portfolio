import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  getBlogPost,
  getBlogPosts,
  getBlogPostsByCategory,
  getProject,
} from "@/lib/mdx";
import { compileMDX } from "next-mdx-remote/rsc";
import remarkGfm from "remark-gfm";
import Image from "next/image";
import Link from "next/link";
import { Mermaid } from "@/components/blog/ClientComponents";
import { postGallery } from "@/components/gallery/PostGallery";
import Dots from "@/components/blog/Dots";
import PostMore, { Arrow } from "@/components/blog/PostMore";
import { rehypeHeadingIds, type PostHeading } from "@/components/blog/headings";
import {
  WRITING_VIEWS,
  neighbours,
  postDate,
  projectName,
} from "@/components/blog/writing";
import { Children, isValidElement } from "react";

interface BlogPostPageProps {
  params: Promise<{ slug: string }>;
}

export async function generateStaticParams() {
  const posts = await getBlogPosts();
  return posts.map((post) => ({
    slug: post.slug,
  }));
}

export async function generateMetadata({
  params,
}: BlogPostPageProps): Promise<Metadata> {
  const { slug } = await params;
  const post = await getBlogPost(slug);

  if (!post) {
    return {
      title: "Post Not Found",
    };
  }

  return {
    title: post.title,
    description: post.description,
  };
}

// Helper function to extract YouTube video ID from URL or return ID if already provided
function getYouTubeVideoId(urlOrId: string): string | null {
  // If it's already just an ID (no special characters except alphanumeric, hyphens, underscores)
  if (/^[a-zA-Z0-9_-]{11}$/.test(urlOrId)) {
    return urlOrId;
  }

  // Try to extract from various YouTube URL formats
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/watch\?.*v=([a-zA-Z0-9_-]{11})/,
  ];

  for (const pattern of patterns) {
    const match = urlOrId.match(pattern);
    if (match && match[1]) {
      return match[1];
    }
  }

  return null;
}

const components = (post: { slug: string; category: string }) => ({
  img: ({
    src,
    alt,
    width,
    height,
  }: React.ImgHTMLAttributes<HTMLImageElement> & {
    width?: number;
    height?: number;
  }) => {
    // Only handle external images (strings starting with http:// or https://)
    if (!src || typeof src !== "string") {
      return null;
    }

    return (
      <div className="mt-8">
        <Image
          src={src}
          alt={alt || ""}
          width={width || 800}
          height={height || 600}
          className="h-auto w-full rounded-photo"
          loading="lazy"
        />
        {alt && (
          <p className="m-0 mt-3 text-center text-[0.875rem] leading-5 text-muted">
            {alt}
          </p>
        )}
      </div>
    );
  },
  ...postGallery(post),
  Mermaid,
  // Render ```mermaid fenced code blocks as diagrams. The code string survives
  // next-mdx-remote/rsc (MDX expressions {...} do not), so this is how diagrams
  // are passed — see Mermaid.tsx.
  pre: (props: React.HTMLAttributes<HTMLPreElement>) => {
    const child = Children.toArray(props.children)[0];
    if (isValidElement(child)) {
      const { className, children } = child.props as {
        className?: string;
        children?: React.ReactNode;
      };
      if (
        typeof children === "string" &&
        className?.includes("language-mermaid")
      ) {
        return <Mermaid chart={children} />;
      }
    }
    return <pre {...props} />;
  },
  YouTube: ({ videoId, url }: { videoId?: string; url?: string }) => {
    const id = videoId || (url ? getYouTubeVideoId(url) : null);

    if (!id) {
      return (
        <div className="mt-8 border-l-2 border-danger py-2 pl-4 text-[0.875rem] leading-5 text-danger">
          Invalid YouTube video ID or URL provided
        </div>
      );
    }

    return (
      <div className="mt-8">
        <div className="relative w-full" style={{ paddingBottom: "56.25%" }}>
          <iframe
            src={`https://www.youtube.com/embed/${id}`}
            title="YouTube video player"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            className="absolute top-0 left-0 h-full w-full rounded-photo"
          />
        </div>
      </div>
    );
  },
});

const LINK = "underline decoration-1 underline-offset-[0.2em] hover:text-muted";

export default async function BlogPostPage({ params }: BlogPostPageProps) {
  const { slug } = await params;
  const post = await getBlogPost(slug);

  if (!post) {
    notFound();
  }

  const view = WRITING_VIEWS[post.category];
  const board = `post-${post.category}`;
  const { older, newer } = neighbours(
    await getBlogPostsByCategory(post.category),
    post.slug
  );

  // The project this post belongs to, for the date line and the rail.
  const project = post.projectSlug ? await getProject(post.projectSlug) : null;
  const projectLabel = project
    ? projectName(project.slug, project.title)
    : null;

  // Compile first: the plugin notes each H2 as it gives it an anchor, and the
  // "On this page" rail is made from that list.
  const headings: PostHeading[] = [];
  const { content } = await compileMDX({
    source: post.content,
    components: components(post),
    options: {
      mdxOptions: {
        remarkPlugins: [remarkGfm],
        rehypePlugins: [rehypeHeadingIds(headings)],
      },
    },
  });

  const rail = headings.length > 0 || project !== null;
  // A life post without a rail is the whole measure (pages-post-life-*).
  const wide = post.category === "life" && !rail;

  return (
    <>
      <header
        aria-labelledby="post-title"
        data-board-section={`${board}/header`}
        className="relative px-4 pt-2 md:p-0"
      >
        <Dots />
        <div className="relative md:mx-auto md:box-content md:max-w-page md:px-10 md:pt-6">
          <Link
            href={view.href}
            className="inline-flex min-h-11 items-center gap-1.5 text-small font-semibold no-underline hover:text-muted"
          >
            <Arrow direction="back" />
            {view.title}
          </Link>
          <p className="m-0 mt-4 text-[0.875rem] leading-5 text-muted md:mt-6 md:text-small md:leading-6">
            <span className="tabular-nums">{postDate(post.date, "long")}</span>
            {project && (
              <>
                {" · "}
                <Link
                  href={`/work/${project.slug}`}
                  className={`font-semibold text-ink ${LINK}`}
                >
                  {projectLabel}
                </Link>
              </>
            )}
          </p>
          <h1
            id="post-title"
            className="m-0 mt-2 max-w-[56rem] text-[2rem] leading-10 font-semibold tracking-[-0.025em] md:mt-3 md:text-[3.5rem] md:leading-16 md:tracking-[-0.03em]"
          >
            {post.title}
          </h1>
          <p className="m-0 mt-3 max-w-[46rem] text-[1.0625rem] leading-[1.625rem] text-muted md:mt-5 md:text-[1.25rem] md:leading-[1.875rem]">
            {post.description}
          </p>
        </div>
      </header>

      <div
        className={
          !wide
            ? "md:mx-auto md:box-content md:grid md:max-w-page md:grid-cols-[minmax(0,46rem)_minmax(0,1fr)] md:items-start md:gap-20 md:px-10 md:pt-6"
            : undefined
        }
      >
        <article
          aria-labelledby="post-title"
          data-board-section={`${board}/article`}
          className={`prose prose-post max-w-none px-4 pt-2 ${
            !wide
              ? "md:p-0"
              : // A life post with no rail: the article is the whole measure and its text keeps
                // the 46 rem column, as pages-post-life-* draws it, so a
                // gallery can be wider than the text.
                "md:mx-auto md:box-content md:max-w-page md:px-10 md:pt-6 md:[&>:not([data-gallery])]:max-w-[46rem]"
          }`}
        >
          {content}
        </article>

        {rail && (
          <aside
            aria-label="On this page"
            data-board-section={`${board}/toc`}
            className="sticky top-6 mt-6 hidden md:block"
          >
            {headings.length > 0 && (
              <>
                <p className="m-0 text-[0.875rem] leading-5 font-semibold text-muted">
                  On this page
                </p>
                <ul className="m-0 mt-2 list-none border-b border-rule p-0 text-small">
                  {headings.map((heading) => (
                    <li key={heading.id} className="border-t border-rule py-2">
                      <a
                        href={`#${heading.id}`}
                        className="no-underline hover:text-muted"
                      >
                        {heading.text}
                      </a>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {project && (
              <>
                <p className="m-0 mt-6 text-[0.875rem] leading-5 font-semibold text-muted">
                  From the project
                </p>
                <p className="m-0 mt-1 text-small">
                  <Link
                    href={`/work/${project.slug}`}
                    className={`font-semibold ${LINK}`}
                  >
                    {`${projectLabel} case study`}
                  </Link>
                </p>
                <p className="m-0 mt-2 text-[0.875rem] leading-5 font-semibold">
                  {"Built by "}
                  <Link href="/seth" prefetch={false} className={LINK}>
                    Seth
                  </Link>
                  {" · Tested by "}
                  <Link href="/christine" prefetch={false} className={LINK}>
                    Christine
                  </Link>
                </p>
              </>
            )}
          </aside>
        )}
      </div>

      <PostMore
        view={view}
        older={older}
        newer={newer}
        boardSection={`${board}/more`}
      />
    </>
  );
}
