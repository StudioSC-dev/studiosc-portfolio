import { HOLLY, HOLLY_PRINTS } from "@/content/holly";
import { CORGI_BODY, CORGI_DOTS, CORGI_EARS } from "./Corgi";
import { HollyPile } from "./HollyPile";

/**
 * Holly, the studio dog (range-light-desktop and range-phone "Holly"): "And"
 * bridging from "The two of us", a pile of six prints, her title and the
 * owner's copy, Breed and Age, her drawing, her rates and a treat button.
 *
 * Rendered on the server: the words and headings are drawn here and handed to
 * HollyPile, which holds the moving parts, with the prints as plain props. No
 * print path or copy ships as client code (PRV-37).
 */

function Heading({ className, id }: { className: string; id?: string }) {
  // Phone and desktop read the title and role in different places, so each
  // width draws its own copy and hides the other (display: none).
  return (
    <div className={className}>
      <h2
        id={id}
        className="m-0 text-[2.25rem] leading-10 font-semibold tracking-[-0.02em] md:text-[2.75rem] md:leading-12"
      >
        {HOLLY.name}
      </h2>
      <p className="mt-1 font-display text-title font-semibold text-accent">
        {HOLLY.role}
      </p>
    </div>
  );
}

/** Back's and next's chevron, drawn along `d`. */
function Chevron({ d }: { d: string }) {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
    >
      <path
        d={d}
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Holly() {
  return (
    <HollyPile
      prints={HOLLY_PRINTS}
      born={HOLLY.born}
      bornTitle={HOLLY.bornTitle}
      groupLabel={HOLLY.groupLabel}
      treatLabel={HOLLY.treatLabel}
      bridge={
        <p
          aria-hidden="true"
          className="mx-auto mt-0 mb-0 w-fit font-display text-[2.25rem] leading-10 font-normal tracking-[-0.02em] md:mx-0 md:w-auto md:pl-64 md:text-[2.75rem] md:leading-12"
        >
          And
        </p>
      }
      phoneHeading={
        <Heading
          className="flex flex-col items-center md:hidden"
          id="holly-title"
        />
      }
      about={
        <>
          <Heading className="hidden md:block" />
          <p className="mt-3 text-base leading-6 md:max-w-[34rem] md:text-[1.0625rem] md:leading-[1.625rem]">
            {HOLLY.copy}
          </p>
        </>
      }
      breed={
        <>
          <dt className="text-muted">Breed</dt>
          <dd className="m-0">{HOLLY.breed}</dd>
          <dt className="text-muted">Age</dt>
        </>
      }
      rates={
        <p className="mx-0 mt-1 mb-0 max-w-60 text-center text-small">
          {HOLLY.rates}
        </p>
      }
      prevIcon={<Chevron d="M12 4.5L6.5 10L12 15.5" />}
      nextIcon={<Chevron d="M8 4.5L13.5 10L8 15.5" />}
      corgi={{ body: CORGI_BODY, earLines: CORGI_EARS, dots: CORGI_DOTS }}
    />
  );
}
