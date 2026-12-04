import type { ImageLoaderProps } from "next/image";

/**
 * The site-wide `next/image` loader (next.config.ts `images.loaderFile`), so
 * Vercel's metered image optimisation is never used (§6 Q7). It ships in the
 * client bundle of every page that renders `next/image`, so it holds no photo
 * manifest: a Cloudinary image on the studio's account gets
 * `f_auto,q_auto,w_<width>` right after `/upload/`, and anything else throws,
 * which fails the build on the page that uses it. Local photos (`/img/<name>`)
 * are resolved on the server by lib/image-loader.ts instead.
 */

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

/**
 * Fails the render, and so the build, on a source the site does not serve.
 * Kept short, since it ships in the client bundle.
 */
export function unsupported(src: string): never {
  throw new Error(`Unsupported image source ${src}`);
}

export default function cloudinaryLoader({
  src,
  width,
}: ImageLoaderProps): string {
  const upload = CLOUDINARY.exec(src);
  if (!upload) unsupported(src);
  return `${upload[1]}f_auto,q_auto,w_${width}/${upload[2]}`;
}
