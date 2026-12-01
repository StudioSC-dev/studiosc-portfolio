import { THREE_OF_US } from "@/content/holly";

/**
 * The photo of the three of us, a pause between Holly and the writing
 * (range-light-desktop and range-phone): a wide photo in a 14px frame, 2:1 on
 * desktop and 3:2 on a phone, with its caption under it.
 */
export function ThreeOfUs() {
  return (
    <div
      data-board-section="home/three"
      className="px-4 pt-12 md:mx-auto md:box-content md:max-w-page md:px-10 md:pt-20"
    >
      <figure className="m-0">
        {/* A plain image, not next/image: its width candidates would round a
            phone's 358 px up to the 800 variant, past what the page may fetch */}
        {/* eslint-disable-next-line @next/next/no-img-element -- served from committed variants */}
        <img
          src={`${THREE_OF_US.src}-800.webp`}
          srcSet={[400, 800, 1200]
            .map((w) => `${THREE_OF_US.src}-${w}.webp ${w}w`)
            .join(", ")}
          sizes="(min-width: 1280px) 75rem, (min-width: 768px) calc(100vw - 5rem), calc(100vw - 2rem)"
          alt={THREE_OF_US.alt}
          width={1200}
          height={800}
          loading="lazy"
          decoding="async"
          className="box-border block aspect-[3/2] h-auto w-full rounded-photo border border-rule bg-peek object-cover object-[50%_50%] md:aspect-[2/1] md:object-[50%_10%]"
        />
        <figcaption className="mt-2 text-center text-[0.875rem] leading-5 text-muted md:text-left">
          {THREE_OF_US.caption}
        </figcaption>
      </figure>
    </div>
  );
}
