import Link from "next/link";
import { HOLLY_404 } from "@/content/holly";
import { OPENER_DOTS, PHONE_DOTS } from "@/components/range/dots";
import { Corgi } from "./Corgi";

/**
 * The 404 (pages-404-desktop and pages-404-phone): "Holly ate this page",
 * with a dot field at the top right and Holly drawn beside, or above, the
 * message. Holly wiggles and twitches her ears once; each carries
 * `data-motion`, so reduced motion shows the final state. The dot field rests
 * at its theme's --dots-opacity and does not move.
 */

function Dots({
  d,
  width,
  height,
  className,
}: {
  d: string;
  width: number;
  height: number;
  className: string;
}) {
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      fill="none"
      className={`pointer-events-none absolute top-0 right-0 ${className}`}
      style={{ opacity: "var(--dots-opacity)" }}
    >
      <path
        d={d}
        data-motion=""
        style={{ stroke: "var(--accent)" }}
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

const LINK =
  "text-small font-semibold text-ink underline decoration-1 underline-offset-[0.2em] hover:text-muted";

export function HollyNotFound() {
  return (
    <section
      aria-labelledby="nf-title"
      data-board-section="404/main"
      className="relative px-4 pt-10 pb-4 text-center md:p-0 md:text-left"
    >
      <Dots
        d={OPENER_DOTS}
        width={220}
        height={620}
        className="hidden md:block"
      />
      <Dots d={PHONE_DOTS} width={120} height={200} className="md:hidden" />
      <div className="relative flex flex-col items-center md:mx-auto md:box-content md:max-w-page md:grid md:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] md:items-center md:gap-16 md:px-10 md:pt-20 md:pb-32">
        <div className="flex flex-col items-center md:items-stretch">
          <p className="mt-6 text-[0.875rem] leading-5 font-semibold text-muted md:mt-0 md:text-small md:leading-6">
            {HOLLY_404.eyebrow}
          </p>
          <h1
            id="nf-title"
            className="mt-2 text-display-phone font-semibold md:mt-3 md:text-display"
          >
            {HOLLY_404.title}
          </h1>
          <p className="mt-3 text-[1.0625rem] leading-[1.625rem] md:mt-5 md:max-w-[36rem] md:text-[1.25rem] md:leading-[1.875rem]">
            {HOLLY_404.lead}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-3 md:mt-8 md:justify-start">
            <Link
              href="/"
              className="box-border inline-flex min-h-12 items-center justify-center gap-2 rounded-control bg-ink px-5 text-small font-semibold text-gallery no-underline"
            >
              {HOLLY_404.home}
            </Link>
            <Link href="/work" className={LINK}>
              {HOLLY_404.work}
            </Link>
            <Link href="/blog" className={LINK}>
              {HOLLY_404.writing}
            </Link>
          </div>
        </div>
        <div className="order-first flex justify-center md:order-none">
          <Corgi
            className="w-52 md:w-88"
            wiggle="wiggle-a 360ms ease-in-out 700ms both"
            ears="ears-a 300ms ease-out 1200ms both"
          />
        </div>
      </div>
    </section>
  );
}
