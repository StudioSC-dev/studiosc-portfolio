import type { ImageLoaderProps } from "next/image";
import manifestJson from "../scripts/photos/manifest.json";

/**
 * The site's `next/image` loader (next.config.ts `images.loaderFile`), so
 * Vercel's metered image optimisation is never used (§6 Q7). It branches by
 * source:
 *
 * - a local photo (`/img/<name>`) gets the narrowest committed variant at
 *   least as wide as asked, or the widest there is, from the manifest
 *   scripts/image-variants.ts writes;
 * - a Cloudinary image on the studio's account gets `f_auto,q_auto,w_<width>`
 *   right after `/upload/`, so Cloudinary sizes it and keeps the asset;
 * - anything else throws, which fails the build on the page that uses it.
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

/**
 * Fails the render, and so the build, on a source the site does not serve:
 * a local path with no committed variants (run scripts/image-variants.ts), or
 * a remote image off the studio's Cloudinary uploads. Kept short, since it
 * ships in the client bundle.
 */
function unsupported(src: string): never {
  throw new Error(`Unsupported image source ${src}`);
}

/** The committed variants of a local photo, narrowest first (as written). */
export function variantsOf(src: string): Variant[] {
  const entry = manifest.images[src];
  if (!entry) unsupported(src);
  return entry.variants;
}

/** The narrowest variant at least `width` wide, or the widest there is. */
export function nearestVariant(src: string, width: number): Variant {
  const variants = variantsOf(src);
  return variants.find((v) => v.width >= width) ?? variants.at(-1)!;
}

/**
 * A Cloudinary upload on the studio's account: exactly
 * `https://res.cloudinary.com/dg0t8ipwi/`, then path segments up to the first
 * `upload/`, then the asset's segments. A segment is plain characters
 * (letters, digits, `_`, `.`, `,`, `-`) and never starts with a dot, so no
 * port, credentials, query, fragment, percent-encoding, backslash, empty or
 * dot segment can let a browser or Cloudinary normalise the request out of
 * the account. Group 1 ends at `/upload/`, where the transform goes; group 2
 * is the asset path, kept byte for byte.
 */
const CLOUDINARY =
  /^(https:\/\/res\.cloudinary\.com\/dg0t8ipwi\/(?:(?!\.)[\w.,-]+\/)*?upload\/)((?:(?!\.)[\w.,-]+\/)*(?!\.)[\w.,-]+)$/;

export default function imageLoader({ src, width }: ImageLoaderProps): string {
  if (src[0] === "/" && src[1] !== "/") return nearestVariant(src, width).src;
  const upload = CLOUDINARY.exec(src);
  if (!upload) unsupported(src);
  return `${upload[1]}f_auto,q_auto,w_${width}/${upload[2]}`;
}
