"use client";

import type { ImgProps } from "next/dist/shared/lib/get-img-props";
import { useState } from "react";

/**
 * One photo of a gallery. `image` and `thumb` are the `<img>` attributes
 * next/image renders for it, resolved by the server parent with photoProps()
 * (lib/image-loader.ts), so every request is a committed variant and neither
 * the photo manifest, the variant lookup nor next/image's client component
 * ships with this one (PRV-37). Each is drawn with its attributes in
 * next/image's order.
 */
export interface GalleryPhoto {
  /** The large photo, at `(min-width: 768px) 40rem, 100vw`. */
  image: ImgProps;
  /** Its thumbnail, at `(min-width: 768px) 4.5rem, 3rem`. */
  thumb: ImgProps;
  alt: string;
  caption: string;
}

/**
 * The mini gallery: one photo at a time with its caption and an "n / N"
 * counter, previous and next that wrap, and thumbnails that pick a photo. A
 * pick crossfades over 200 ms, and instantly under reduced motion (the
 * `data-fade` rule in globals.css). It is drawn on the person pages
 * (range-profile-*-desktop, pages-seth-phone, pages-christine-phone) and in
 * `pages-post-life-*`; PRV-16 registers the same component for posts.
 */
export default function Gallery({
  photos,
  label = "Photos",
  frame = "profile",
  section,
}: {
  photos: readonly GalleryPhoto[];
  /** The figure's accessible name. */
  label?: string;
  /**
   * The frame it is drawn in: the profile pages' (40 rem wide) or a post's
   * (`pages-post-life-*`: 56 rem wide, 2.5 rem below the text). A post's sits
   * inside `.prose`, so it opts out of the typography's rules for the elements
   * it owns.
   */
  frame?: "profile" | "post";
  /** The board section the figure stands for (`data-board-section`). */
  section?: string;
}) {
  const post = frame === "post";
  const [active, setActive] = useState(0);
  const count = photos.length;
  const pick = (index: number) => setActive((index + count) % count);
  const current = photos[active];

  const arrow =
    "inline-flex size-11 cursor-pointer appearance-none items-center justify-center rounded-control border border-ink bg-transparent p-0 text-ink [font:revert]";

  return (
    <figure
      aria-label={label}
      data-gallery=""
      data-board-section={section}
      className={
        post
          ? "not-prose m-0 mt-10! text-base leading-[1.625rem] md:max-w-[56rem]"
          : "m-0 mt-5 md:max-w-[40rem]"
      }
    >
      <div className="relative box-border aspect-[4/3] overflow-hidden rounded-photo border border-rule bg-peek">
        {photos.map(({ image }, index) => (
          // eslint-disable-next-line @next/next/no-img-element -- photoProps() is next/image's own output
          <img
            key={image.src}
            alt={index === active ? photos[index].alt : ""}
            data-fade=""
            data-gallery-photo=""
            fetchPriority={image.fetchPriority}
            loading={image.loading}
            width={image.width}
            height={image.height}
            decoding={image.decoding}
            data-nimg="1"
            className={`absolute inset-0 block size-full object-contain transition-opacity duration-200 ease-[ease] ${
              post ? "rounded-none! " : ""
            }${index === active ? "opacity-100" : "opacity-0"}`}
            style={image.style}
            sizes={image.sizes}
            srcSet={image.srcSet}
            src={image.src}
          />
        ))}
      </div>
      <figcaption
        aria-live="polite"
        className="mt-2 min-h-5 text-[0.875rem] leading-5 text-muted"
      >
        {current.caption}
      </figcaption>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-label="Previous photo"
            onClick={() => pick(active - 1)}
            className={arrow}
          >
            <svg
              aria-hidden="true"
              width="20"
              height="20"
              viewBox="0 0 20 20"
              fill="none"
            >
              <path
                d="M12 4.5L6.5 10L12 15.5"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <p
            data-gallery-counter=""
            className={`m-0 min-w-12 text-center text-small font-semibold tabular-nums${
              post ? " m-0! text-small!" : ""
            }`}
          >
            {active + 1} / {count}
          </p>
          <button
            type="button"
            aria-label="Next photo"
            onClick={() => pick(active + 1)}
            className={arrow}
          >
            <svg
              aria-hidden="true"
              width="20"
              height="20"
              viewBox="0 0 20 20"
              fill="none"
            >
              <path
                d="M8 4.5L13.5 10L8 15.5"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
        <div
          className={[
            "mt-3 flex basis-full gap-1.5 md:mt-0 md:basis-auto md:gap-2",
            // Thumbnails wrap when a gallery has more than a row holds.
            post && "max-w-full flex-wrap",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {photos.map(({ thumb }, index) => (
            <button
              key={thumb.src}
              type="button"
              aria-label={`Photo ${index + 1} of ${count}`}
              aria-pressed={index === active}
              onClick={() => pick(index)}
              className={`box-border size-12 flex-none cursor-pointer appearance-none overflow-hidden rounded-control border-2 bg-peek p-0 text-black md:size-[4.5rem] ${
                index === active ? "border-ink" : "border-rule"
              }`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- photoProps() is next/image's own output */}
              <img
                alt=""
                fetchPriority={thumb.fetchPriority}
                loading={thumb.loading}
                width={thumb.width}
                height={thumb.height}
                decoding={thumb.decoding}
                data-nimg="1"
                className={`block size-full object-cover${post ? " rounded-none!" : ""}`}
                style={thumb.style}
                sizes={thumb.sizes}
                srcSet={thumb.srcSet}
                src={thumb.src}
              />
            </button>
          ))}
        </div>
      </div>
    </figure>
  );
}
