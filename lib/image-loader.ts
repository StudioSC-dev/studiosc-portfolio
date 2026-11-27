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

/** The only remote origin and account images may come from. */
export const CLOUDINARY_HOST = "res.cloudinary.com";
export const CLOUDINARY_ACCOUNT = "dg0t8ipwi";

const UPLOAD = "/upload/";

/**
 * Fails the render, and so the build, on a source the site does not serve:
 * a local path with no committed variants (run scripts/image-variants.ts), or
 * a remote image off the studio's Cloudinary uploads. Kept short, since it
 * ships in the client bundle.
 */
function unsupported(src: string): never {
  throw new Error(`Unsupported image source ${src}`);
}

/** The committed variants of a local photo, narrowest first. */
export function variantsOf(src: string): Variant[] {
  const entry = manifest.images[src];
  if (!entry) unsupported(src);
  return [...entry.variants].sort((a, b) => a.width - b.width);
}

/** The narrowest variant at least `width` wide, or the widest there is. */
export function nearestVariant(src: string, width: number): Variant {
  const variants = variantsOf(src);
  return variants.find((v) => v.width >= width) ?? variants.at(-1)!;
}

/**
 * A Cloudinary upload on the studio's account, with the transform inserted
 * right after `/upload/`. The URL is parsed, and taken only when it is
 * already in normal form: HTTPS, exactly the Cloudinary host (no port or
 * credentials), no query or fragment, and a path inside `/dg0t8ipwi/` that no
 * dot segment or encoded slash, backslash or dot can move elsewhere. The rest
 * of the path is kept byte for byte, so the asset stays the same one.
 */
function cloudinary(src: string, width: number): string {
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return unsupported(src);
  }
  const { pathname } = url;
  const at = pathname.indexOf(UPLOAD);
  if (
    url.protocol !== "https:" ||
    url.host !== CLOUDINARY_HOST ||
    url.origin + pathname !== src ||
    !pathname.startsWith(`/${CLOUDINARY_ACCOUNT}/`) ||
    /%(2f|5c|2e)/i.test(pathname) ||
    at < 0
  )
    unsupported(src);
  const cut = at + UPLOAD.length;
  return `${url.origin}${pathname.slice(0, cut)}f_auto,q_auto,w_${width}/${pathname.slice(cut)}`;
}

export default function imageLoader({ src, width }: ImageLoaderProps): string {
  if (src.startsWith("/") && !src.startsWith("//"))
    return nearestVariant(src, width).src;
  if (/^https?:\/\//i.test(src)) return cloudinary(src, width);
  return unsupported(src);
}
