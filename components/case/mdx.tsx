import { Children, isValidElement, type ReactNode } from "react";
import Image from "next/image";
import { MDXRemote } from "next-mdx-remote/rsc";
import remarkGfm from "remark-gfm";
import { Mermaid } from "@/components/blog/ClientComponents";

export const LINK =
  "text-ink underline decoration-1 underline-offset-[0.2em] hover:text-muted";

const options = { mdxOptions: { remarkPlugins: [remarkGfm] } };

/** The components every case body gets. */
const base = {
  Mermaid,
  // Render ```mermaid fenced code blocks as diagrams (MDX expressions {...} are
  // stripped by next-mdx-remote/rsc, so diagrams are passed as code blocks).
  pre: (props: React.HTMLAttributes<HTMLPreElement>) => {
    const child = Children.toArray(props.children)[0];
    if (isValidElement(child)) {
      const { className, children } = child.props as {
        className?: string;
        children?: ReactNode;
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
  img: ({
    src,
    alt,
    width,
    height,
  }: React.ImgHTMLAttributes<HTMLImageElement> & {
    width?: number;
    height?: number;
  }) => {
    if (!src || typeof src !== "string") return null;
    return (
      <div className="my-8">
        <Image
          src={src}
          alt={alt || ""}
          width={width || 800}
          height={height || 600}
          className="h-auto w-full rounded-sm"
          loading="lazy"
        />
        {alt && <p className="label mt-3 text-center">{alt}</p>}
      </div>
    );
  },
};

const unwrapped = {
  ...base,
  p: ({ children }: { children?: ReactNode }) => <>{children}</>,
  a: ({ href, children }: { href?: string; children?: ReactNode }) => (
    <a href={href} className={LINK}>
      {children}
    </a>
  ),
};

/** Markdown that needs the MDX pipeline: emphasis, code, links, markup. */
const NEEDS_MDX = /[`*_[<{&]/;

/** One line of a list item or a fact, as inline markdown, with no paragraph around it. */
export function Inline({ md }: { md: string }) {
  if (!NEEDS_MDX.test(md)) return <>{md}</>;
  return <MDXRemote source={md} components={unwrapped} options={options} />;
}

const bodyComponents = {
  ...base,
  p: ({ children }: { children?: ReactNode }) => (
    <p className="mt-4 first:mt-0">{children}</p>
  ),
  a: unwrapped.a,
};

/** A mapped paragraph or two, in the board's body type. */
export function Body({ md }: { md: string }) {
  return (
    <MDXRemote source={md} components={bodyComponents} options={options} />
  );
}

/** A section the board does not draw, kept as the file wrote it. */
export function Prose({ md }: { md: string }) {
  return (
    <div className="prose prose-lg max-w-none">
      <MDXRemote source={md} components={base} options={options} />
    </div>
  );
}
