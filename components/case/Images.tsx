import Image from "next/image";
import { preload } from "react-dom";
import { photoProps } from "@/lib/image-loader";
import type { ProjectImage, ProjectShot } from "@/types";

const FRAME =
  "relative box-border block w-full overflow-hidden rounded-plate border border-rule bg-peek";

/**
 * A screenshot a case ships itself, under `public/work/<slug>/`: already a
 * sized WebP, served as it is. Any other source goes through the site's loader.
 */
const OWN = /^\/work\/[a-z0-9-]+\/[a-z0-9._-]+\.webp$/;

/** A local photo, a key of the photo manifest (`/img/<name>`). */
const isLocalPhoto = (src: string) =>
  src[0] === "/" && src[1] !== "/" && !OWN.test(src);

function Shot({
  image,
  sizes,
  priority,
}: {
  image: ProjectImage;
  sizes: string;
  priority?: boolean;
}) {
  // A local photo is resolved here on the server through lib/image-loader
  // and drawn as the `<img>` next/image renders, attributes in its order,
  // with the image preload next/image adds for a priority photo. Neither the
  // photo manifest, the variant lookup nor another client component ships
  // with the page (PRV-37).
  if (isLocalPhoto(image.src)) {
    const {
      fetchPriority,
      loading,
      width,
      height,
      decoding,
      className,
      style,
      sizes: imageSizes,
      srcSet,
      src,
      ...rest
    } = photoProps({
      src: image.src,
      alt: image.alt,
      width: image.width,
      height: image.height,
      sizes,
      priority,
      style: { color: "inherit" },
      className: "block size-full object-cover object-top",
    });
    if (priority && src)
      preload(src, {
        as: "image",
        imageSrcSet: srcSet,
        imageSizes,
        fetchPriority,
      });
    return (
      // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text -- photoProps() is next/image's own output, alt included
      <img
        {...rest}
        fetchPriority={fetchPriority}
        loading={loading}
        width={width}
        height={height}
        decoding={decoding}
        data-nimg="1"
        className={className}
        style={style}
        sizes={imageSizes}
        srcSet={srcSet}
        src={src}
      />
    );
  }
  return (
    <Image
      src={image.src}
      alt={image.alt}
      width={image.width}
      height={image.height}
      sizes={sizes}
      priority={priority}
      unoptimized={OWN.test(image.src)}
      // next/image hides alt text with a transparent colour; the frame takes
      // the text colour.
      style={{ color: "inherit" }}
      className="block size-full object-cover object-top"
    />
  );
}

/** The lead screenshot in the board's frame: 16 to 9 at 1440, 16 to 10 at 390. */
export function LeadFrame({ lead }: { lead: ProjectImage }) {
  return (
    <div
      data-board-section="case/lead"
      className="px-4 pt-8 md:mx-auto md:box-content md:max-w-page md:px-10 md:pt-14"
    >
      <div className={`${FRAME} aspect-[16/10] md:aspect-video`}>
        <Shot image={lead} sizes="(min-width: 1520px) 1200px, 100vw" priority />
      </div>
    </div>
  );
}

/** The gallery: up to three captioned frames, three across at 1440. */
export function Gallery({ shots }: { shots: ProjectShot[] }) {
  return (
    <section
      aria-labelledby="shots-title"
      data-board-section="case/shots"
      className="px-4 pt-12 md:mx-auto md:box-content md:max-w-page md:px-10 md:pt-20"
    >
      <h2
        id="shots-title"
        className="text-section-phone font-semibold md:text-section"
      >
        Screenshots
      </h2>
      <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-3 md:gap-6">
        {shots.map((shot) => (
          <figure key={shot.src} className="m-0 min-w-0">
            <div className={`${FRAME} aspect-[16/10]`}>
              <Shot
                image={shot}
                sizes="(min-width: 1520px) 384px, (min-width: 768px) 30vw, 100vw"
              />
            </div>
            <figcaption className="mt-2 text-[0.875rem] leading-5 text-muted">
              {shot.caption}
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}
