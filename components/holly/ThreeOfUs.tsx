import Image from "next/image";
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
        <Image
          src={THREE_OF_US.src}
          alt={THREE_OF_US.alt}
          width={1200}
          height={800}
          sizes="(min-width: 1360px) 75rem, 100vw"
          // next/image hides alt text with a transparent colour; the board's
          // photo frame takes the text colour.
          style={{ color: "inherit" }}
          className="box-border block aspect-[3/2] h-auto w-full rounded-photo border border-rule bg-peek object-cover object-[50%_50%] md:aspect-[2/1] md:object-[50%_10%]"
        />
        <figcaption className="mt-2 text-center text-[0.875rem] leading-5 text-muted md:text-left">
          {THREE_OF_US.caption}
        </figcaption>
      </figure>
    </div>
  );
}
