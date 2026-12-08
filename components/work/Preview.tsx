import { photoProps } from "@/lib/image-loader";
import type { ProjectImage } from "@/types";

/**
 * A screenshot a case ships itself, under `public/work/<slug>/`: already a
 * sized WebP, so it is served as it is (`unoptimized`), with the same
 * attributes the site's loader path gives every other preview.
 */
const OWN = /^\/work\/[a-z0-9-]+\/[a-z0-9._-]+\.webp$/;

const FRAME =
  "box-border flex size-22 flex-none flex-col overflow-hidden rounded-[8px] border border-rule bg-peek md:size-auto md:aspect-[16/10] md:rounded-[10px]";

const SIZES = "(min-width: 768px) 11rem, 5.5rem";

/**
 * A project's preview in the Work board's frame: 11rem wide at 16 to 10 on
 * desktop, a 5.5rem square on a phone. Every image is resolved on the server
 * by the site's loader (`photoProps`, a case's own file served as it is) and
 * drawn as a plain `<img>`, so no image component ships to the page. A project with no image
 * draws the board's neutral frame.
 */
export function Preview({
  image,
  colour,
}: {
  image?: ProjectImage;
  colour?: string;
}) {
  if (!image) {
    return (
      <div aria-hidden="true" className={FRAME}>
        <div className="border-b border-rule px-1.5 py-1 md:px-2 md:py-1.5">
          <span className="block size-[0.3125rem] rounded-pill bg-rule shadow-[0.5rem_0_var(--rule),1rem_0_var(--rule)]" />
        </div>
        <div className="flex flex-1 flex-col gap-1 p-1.5 md:gap-1.5 md:p-2.5">
          <span
            className="block h-3.5 rounded-[3px] bg-muted md:h-7"
            style={colour ? { background: colour } : undefined}
          />
          <span className="block h-1 w-[70%] rounded-[2px] bg-rule md:h-1.5" />
          <span className="block h-1 w-[45%] rounded-[2px] bg-rule md:h-1.5" />
          <span className="mt-auto text-[0.625rem] leading-3 font-semibold text-muted md:text-caption">
            Preview to come
          </span>
        </div>
      </div>
    );
  }
  const props = photoProps({
    src: image.src,
    alt: image.alt,
    width: image.width,
    height: image.height,
    sizes: SIZES,
    unoptimized: OWN.test(image.src),
    style: { color: "inherit" },
    className: "block size-full object-cover object-top",
  });
  return (
    <div className={FRAME}>
      {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text -- photoProps() is next/image's own output, alt included */}
      <img {...props} />
    </div>
  );
}
