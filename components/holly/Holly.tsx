"use client";

import {
  useReducer,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { HOLLY, HOLLY_PRINTS } from "@/content/holly";
import { Corgi } from "./Corgi";

/**
 * Holly, the studio dog (range-light-desktop and range-phone "Holly"): "And"
 * bridging from "The two of us", a pile of six prints, her title and the
 * owner's copy, Breed and Age, her drawing, her rates and a treat button.
 *
 * Her state is this page's only: the pile's position, and the treats given.
 * Nothing moves unless the visitor acts. Back, next and the arrow keys turn
 * the pile; a treat turns it forward once, wiggles her rear and twitches her
 * ears. Each animation carries `data-motion` (a transition, `data-fade`), so
 * reduced motion changes the print at once.
 */

const COUNT = HOLLY_PRINTS.length;

/** The top print lies flat; the next two show behind it. */
const LAYOUT = [
  "none",
  "translate(0.75rem, -0.25rem) rotate(4deg)",
  "translate(-0.75rem, 0.375rem) rotate(-3deg)",
] as const;

interface Pile {
  /** The print on top, 0 to 5. */
  top: number;
  /** Turns so far; its parity alternates the `-a` and `-b` animations. */
  step: number;
  way: "none" | "next" | "prev";
  treats: number;
  /** Prints that have been, or are, one of the three that show. */
  seen: readonly boolean[];
}

type Action = "next" | "prev" | "treat";

/** The prints at the top three places: all that can be seen. */
const showing = (top: number, seen: readonly boolean[]) =>
  seen.map((was, index) => was || (index - top + COUNT) % COUNT < 3);

function reduce(pile: Pile, action: Action): Pile {
  const forward = action !== "prev";
  const top = (pile.top + (forward ? 1 : COUNT - 1)) % COUNT;
  return {
    top,
    step: pile.step + 1,
    way: forward ? "next" : "prev",
    treats: pile.treats + (action === "treat" ? 1 : 0),
    seen: showing(top, pile.seen),
  };
}

const START: Pile = {
  top: 0,
  step: 0,
  way: "none",
  treats: 0,
  seen: showing(
    0,
    HOLLY_PRINTS.map(() => false)
  ),
};

/** How many places print `index` lies below the top. */
const depth = (pile: Pile, index: number) => (index - pile.top + COUNT) % COUNT;

/**
 * The print that moved on the last turn: forward, the one now at the back
 * tucks away; back, the one now on top untucks. 300 ms, as the boards run it.
 */
function moved(pile: Pile, index: number): string {
  const which = pile.step % 2 ? "a" : "b";
  const d = depth(pile, index);
  if (pile.way === "next" && d === COUNT - 1)
    return `tuck-${which} 300ms ease-in-out`;
  if (pile.way === "prev" && d === 0)
    return `untuck-${which} 300ms ease-in-out`;
  return "none";
}

const never = () => () => {};
const NOT_YET = () => "";

/**
 * Her age: the whole days from her birthday to the visitor's calendar date,
 * both as UTC midnights of a date, over 365.25, to two decimals. Worked out
 * in the browser only, once, with no timer.
 */
function age(): string {
  const { year, month, day } = HOLLY.born;
  const now = new Date();
  const days =
    (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) -
      Date.UTC(year, month - 1, day)) /
    86_400_000;
  return `${(days / 365.25).toFixed(2)} years old`;
}

const ICON_BUTTON =
  "box-border inline-flex size-11 appearance-none items-center justify-center rounded-control border border-ink bg-transparent p-0 text-ink [font:revert]";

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

export function Holly() {
  const [pile, dispatch] = useReducer(reduce, START);
  // Worked out once, after mount: a later render (a turn of the pile) never
  // recomputes it, so it only changes on a reload.
  const [once] = useState(() => {
    let years: string | undefined;
    return () => (years ??= age());
  });
  const years = useSyncExternalStore(never, once, NOT_YET);

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    dispatch(event.key === "ArrowRight" ? "next" : "prev");
  };

  const treated = pile.treats > 0;
  const which = pile.treats % 2 ? "a" : "b";
  const wiggle = treated ? `wiggle-${which} 360ms ease-in-out` : undefined;
  const ears = treated ? `ears-${which} 300ms ease-out` : undefined;

  return (
    <section
      aria-labelledby="holly-title"
      data-board-section="home/holly"
      className="px-4 pt-10 text-center md:mx-auto md:box-content md:max-w-page md:px-10 md:pt-14 md:text-left"
    >
      <p
        aria-hidden="true"
        className="mx-auto mt-0 mb-0 w-fit font-display text-[2.25rem] leading-10 font-normal tracking-[-0.02em] md:mx-0 md:w-auto md:pl-64 md:text-[2.75rem] md:leading-12"
      >
        And
      </p>
      <div className="flex flex-col items-center md:mt-1 md:grid md:grid-cols-[13rem_minmax(0,1fr)_15rem] md:items-start md:gap-12">
        <Heading
          className="flex flex-col items-center md:hidden"
          id="holly-title"
        />
        <div className="mt-5 flex flex-col items-center gap-3 md:mt-0">
          <div
            role="group"
            aria-label={HOLLY.groupLabel}
            tabIndex={0}
            onKeyDown={onKey}
            className="relative isolate size-48 rounded-holly md:size-52"
          >
            {HOLLY_PRINTS.map((print, index) => {
              const d = depth(pile, index);
              const style: CSSProperties = {
                objectPosition: print.position,
                zIndex: COUNT - d,
                transform: LAYOUT[Math.min(d, 2)],
                animation: moved(pile, index),
                transition: "transform 220ms ease",
              };
              return (
                // eslint-disable-next-line @next/next/no-img-element -- six prints stacked in one frame, served from committed variants
                <img
                  key={print.src}
                  src={pile.seen[index] ? `${print.src}-400.webp` : undefined}
                  srcSet={
                    pile.seen[index]
                      ? `${print.src}-400.webp 400w, ${print.src}-800.webp 800w`
                      : undefined
                  }
                  sizes="(min-width: 768px) 11.5rem, 10.5rem"
                  alt={d === 0 ? print.alt : ""}
                  aria-hidden={d === 0 ? undefined : true}
                  width={600}
                  height={600}
                  loading="lazy"
                  decoding="async"
                  data-fade=""
                  data-motion=""
                  className="absolute top-3 left-3 box-border block size-[calc(100%-1.5rem)] rounded-holly border border-rule bg-plate object-cover"
                  style={style}
                />
              );
            })}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Previous photo of Holly"
              onClick={() => dispatch("prev")}
              className={ICON_BUTTON}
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
              aria-live="polite"
              className="m-0 min-w-[3.25rem] text-center text-small font-semibold tabular-nums"
            >
              {pile.top + 1} / {COUNT}
            </p>
            <button
              type="button"
              aria-label="Next photo of Holly"
              onClick={() => dispatch("next")}
              className={ICON_BUTTON}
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
        </div>
        <div>
          <Heading className="hidden md:block" />
          <p className="mt-3 text-base leading-6 md:max-w-[34rem] md:text-[1.0625rem] md:leading-[1.625rem]">
            {HOLLY.copy}
          </p>
          <div className="flex justify-center md:block">
            <dl className="mt-4 grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-4 gap-y-1 text-left text-small">
              <dt className="text-muted">Breed</dt>
              <dd className="m-0">{HOLLY.breed}</dd>
              <dt className="text-muted">Age</dt>
              <dd title={HOLLY.bornTitle} className="m-0 tabular-nums">
                <span
                  data-age=""
                  className="inline-block w-[7.5rem] whitespace-nowrap"
                >
                  {years}
                </span>
              </dd>
            </dl>
          </div>
        </div>
        <div className="mt-6 flex flex-col items-center gap-3 md:mt-0">
          <Corgi className="w-[9.5rem] md:w-44" wiggle={wiggle} ears={ears} />
          <p className="mx-0 mt-1 mb-0 max-w-60 text-center text-small">
            {HOLLY.rates}
          </p>
          <button
            type="button"
            onClick={() => dispatch("treat")}
            className="box-border inline-flex min-h-11 appearance-none items-center justify-center rounded-pill border border-ink bg-transparent px-[1.125rem] font-[inherit] text-small font-semibold text-ink"
          >
            {HOLLY.treatLabel}
          </button>
          <p aria-live="polite" className="m-0 text-small tabular-nums">
            Treats today: {pile.treats}
          </p>
        </div>
      </div>
    </section>
  );
}
