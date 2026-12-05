import type { ImageLoaderProps } from "next/image";
import {
  getImgProps,
  type ImageProps,
  type ImgProps,
} from "next/dist/shared/lib/get-img-props";
import type { ImageConfigComplete } from "next/dist/shared/lib/image-config";
import manifestJson from "../scripts/photos/manifest.json";
import cloudinaryLoader, { unsupported } from "./cloudinary-loader";

/**
 * The site's image loader for server components, so Vercel's metered image
 * optimisation is never used (§6 Q7). It branches by source:
 *
 * - a local photo (`/img/<name>`) gets the narrowest committed variant at
 *   least as wide as asked, or the widest there is, from the manifest
 *   scripts/image-variants.ts writes;
 * - a post photo (`/blog/<slug>/<file>`) gets the same choice from the post's
 *   own variant manifest, `public/blog/<slug>/photos.json`, which
 *   scripts/photos/cli.ts writes (PRV-16);
 * - a Cloudinary image on the studio's account goes to lib/cloudinary-loader.ts,
 *   the site-wide `next/image` loader (next.config.ts `images.loaderFile`);
 * - anything else throws, which fails the build on the page that uses it.
 *
 * It is server-only: a server component renders a plain `<img>` from
 * `photoProps()`, so neither the manifest nor the variant lookup reaches the
 * client bundle (PRV-37). A client component must never import it.
 */

interface Variant {
  src: string;
  width: number;
  height: number;
}

interface Manifest {
  images: Record<string, { source: string; variants: Variant[] }>;
}

const manifest: Manifest = manifestJson;

/** A post's variant manifest: each photo's variants, narrowest first. */
interface PostManifest {
  photos: Record<string, { variants: Variant[] }>;
}

/**
 * The variants of the post photo `src` is one file of, narrowest first, from
 * the post's manifest under `root` (the repo, by default). A source that is
 * not a variant the manifest lists is unsupported.
 */
export function postVariantsOf(
  src: string,
  root = /*turbopackIgnore: true*/ process.cwd()
): Variant[] {
  const slug = /^\/blog\/([a-z0-9]+(?:-[a-z0-9]+)*)\/[^/]+$/.exec(src)?.[1];
  // Loaded at call time, not imported, so a client bundle that pulls this
  // file in still builds (and photo-bundle's planted bundles stay buildable).
  const fs = process.getBuiltinModule("node:fs");
  const file = slug && `${root}/public/blog/${slug}/photos.json`;
  if (!file || !fs.existsSync(/*turbopackIgnore: true*/ file)) unsupported(src);
  const { photos } = JSON.parse(
    fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8")
  ) as PostManifest;
  const entry = Object.values(photos).find((p) =>
    p.variants.some((v) => v.src === src)
  );
  if (!entry) unsupported(src);
  return entry.variants;
}

/** The committed variants of a local photo, narrowest first (as written). */
export function variantsOf(src: string): Variant[] {
  if (src.startsWith("/blog/")) return postVariantsOf(src);
  const entry = manifest.images[src];
  if (!entry) unsupported(src);
  return entry.variants;
}

/** The narrowest variant at least `width` wide, or the widest there is. */
export function nearestVariant(src: string, width: number): Variant {
  const variants = variantsOf(src);
  return variants.find((v) => v.width >= width) ?? variants.at(-1)!;
}

export default function imageLoader(props: ImageLoaderProps): string {
  const { src, width } = props;
  if (src[0] === "/" && src[1] !== "/") return nearestVariant(src, width).src;
  return cloudinaryLoader(props);
}

/**
 * The `<img>` props `next/image` renders for `props`, through this loader:
 * what `getImageProps()` from `next/image` returns, from the same function
 * (`getImgProps`) and the same build-time image config. It is imported from
 * its own module because `next/image` also exports the client `<Image>`, and
 * importing it from a server component ships that component, and the
 * site-wide loader with it, to the page's client bundle.
 */
export function photoProps(props: Omit<ImageProps, "loader">): ImgProps {
  return getImgProps(
    { ...props, loader: imageLoader },
    {
      defaultLoader: imageLoader,
      // Replaced at build time by Next with the configured image sizes, as
      // in next/image's own getImageProps(); undefined outside a Next build,
      // where getImgProps falls back to Next's defaults.
      imgConf: process.env.__NEXT_IMAGE_OPTS as unknown as ImageConfigComplete,
    }
  ).props;
}
