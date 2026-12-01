import manifest from "../../../scripts/photos/manifest.json";

/**
 * Pure checks the case-template spec shares with its planted-defect proofs.
 */

/** The variant paths the image manifest registers for a local photo. */
export function manifestVariants(src: string): string[] {
  const images = manifest.images as Record<
    string,
    { variants: { src: string }[] } | undefined
  >;
  return images[src]?.variants.map((v) => v.src) ?? [];
}

/**
 * Whether `rendered` is the case's `configured` source as the site serves it:
 * a Cloudinary upload through the loader's transform; a local photo through
 * one of the variants the manifest registers for that name; a direct case
 * file (`/work/<slug>/*.webp`) at exactly its path.
 */
export function servesSource(configured: string, rendered: string): boolean {
  if (configured.startsWith("/")) {
    const served = new URL(rendered).pathname;
    const variants = manifestVariants(configured);
    return variants.length > 0
      ? variants.includes(served)
      : served === configured;
  }
  const upload =
    /^(https:\/\/res\.cloudinary\.com\/dg0t8ipwi\/.*?\/upload\/)(.+)$/.exec(
      configured
    );
  return (
    upload !== null &&
    rendered.startsWith(`${upload[1]}f_auto,q_auto,w_`) &&
    rendered.endsWith(`/${upload[2]}`)
  );
}
