import { Children, isValidElement, type ReactNode } from "react";
import { photoProps, variantsOf } from "@/lib/image-loader";
import Gallery, { type GalleryPhoto } from "./Gallery";

/**
 * `<Gallery>` and `<Photo>` for a post's MDX. Every prop is a string, because
 * next-mdx-remote/rsc strips expressions (`width={1200}` never arrives):
 *
 *   <Gallery>
 *     <Photo src="/blog/<slug>/<name>-1600.webp" width="1200" height="800"
 *       alt="..." caption="..." />
 *   </Gallery>
 *
 * `npm run photos -- <slug> <photos>` prints exactly that. A bad prop throws
 * an error that names the post, so the production build fails there instead
 * of shipping a broken gallery. The photos are resolved here, on the server,
 * through lib/image-loader.ts and the post's variant manifest, and the shared
 * client Gallery gets only the resolved `<img>` props (PRV-37).
 */

export interface PhotoProps {
  src?: unknown;
  width?: unknown;
  height?: unknown;
  alt?: unknown;
  caption?: unknown;
}

interface Post {
  slug: string;
  category: string;
}

/** A positive whole number of pixels, written in plain digits. */
const PIXELS = /^[1-9]\d{0,5}$/;

/** What `npm run photos` prints in place of the alt text and the caption. */
const PLACEHOLDER = /^\s*TODO/i;

function failIn(slug: string, what: string): never {
  throw new Error(`Invalid <Gallery> in content/blog/${slug}.mdx: ${what}`);
}

/** The photo `props` describe, or an error naming the post and the prop. */
export function parsePhoto(slug: string, props: PhotoProps, position: number) {
  const fail = (what: string) => failIn(slug, what);
  const at = `<Photo> ${position}`;
  const text = (name: "src" | "alt" | "caption") => {
    const value = props[name];
    if (typeof value !== "string" || !value.trim())
      return fail(`${at}: "${name}" is required, as a non-empty string`);
    return value;
  };
  const pixels = (name: "width" | "height") => {
    const value = props[name];
    if (typeof value !== "string")
      return fail(`${at}: "${name}" is required, as a string`);
    if (!PIXELS.test(value))
      return fail(
        `${at}: "${name}" must be a positive whole number of pixels, got "${value}"`
      );
    return Number(value);
  };
  const src = text("src");
  const alt = text("alt");
  const caption = text("caption");
  const width = pixels("width");
  const height = pixels("height");
  if (!src.startsWith(`/blog/${slug}/`))
    fail(`${at}: "src" must be under /blog/${slug}/, got "${src}"`);
  for (const [name, value] of [
    ["alt", alt],
    ["caption", caption],
  ])
    if (PLACEHOLDER.test(value))
      fail(`${at}: "${name}" still holds the TODO placeholder`);
  return { src, alt, caption, width, height };
}

export function postGallery(post: Post) {
  const fail = (what: string) => failIn(post.slug, what);
  const parse = (props: PhotoProps, position: number) =>
    parsePhoto(post.slug, props, position);

  /**
   * A `<Gallery>` reads its `<Photo>` children's props and draws them itself,
   * so a `<Photo>` that is ever rendered has no gallery around it.
   */
  function Photo() {
    return fail("a <Photo> must be inside a <Gallery>");
  }

  function PostGallery({ children }: { children?: ReactNode }) {
    const photos: GalleryPhoto[] = [];
    for (const child of Children.toArray(children)) {
      if (typeof child === "string" && !child.trim()) continue;
      if (!isValidElement(child) || child.type !== Photo)
        return fail("it may hold only <Photo> elements");
      const { src, alt, caption, width, height } = parse(
        child.props as PhotoProps,
        photos.length + 1
      );
      // The photo is its own widest variant, as the command prints it; the
      // manifest must list it, or the build fails here.
      const variants = variantsOf(src);
      // Next labels each candidate with the width it was asked for; the
      // browser must be told the width each file really has, or a phone
      // fetches the 1600 px file as if it were 828 px wide.
      // One candidate per width: equal-width variants (a source no wider than
      // the narrowest size) would repeat a descriptor.
      const byWidth = new Map<number, string>();
      for (const v of variants)
        if (!byWidth.has(v.width)) byWidth.set(v.width, v.src);
      const srcSet = [...byWidth]
        .map(([width, file]) => `${file} ${width}w`)
        .join(", ");
      const resolve = (sizes: string) => ({
        ...photoProps({
          src,
          alt: "",
          width,
          height,
          sizes,
          style: { color: "inherit" },
        }),
        srcSet,
      });
      photos.push({
        image: resolve("(min-width: 768px) 56rem, calc(100vw - 2rem)"),
        thumb: resolve("(min-width: 768px) 4.5rem, 3rem"),
        alt,
        caption,
      });
    }
    if (photos.length === 0) fail("it holds no <Photo>");
    return (
      <Gallery
        photos={photos}
        label="Gallery"
        frame="post"
        section={`post-${post.category}/gallery`}
      />
    );
  }

  return { Gallery: PostGallery, Photo };
}
