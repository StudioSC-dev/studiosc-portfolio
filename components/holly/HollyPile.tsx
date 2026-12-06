"use client";

import {
  useReducer,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { HollyPrint } from "@/content/holly";
import { CorgiFrame } from "./CorgiFrame";

/**
 * Holly's moving parts: the pile of prints, back and next, Age, her drawing
 * and the treat button. Holly (the server parent) hands in the prints and
 * renders every still part (the words, the headings, the icons and her
 * drawing's lines) into the slots, so neither the print paths nor the owner's
 * copy ship as client code (PRV-37), and the client code stays small.
 *
 * Her state is this page's only: the pile's position, and the treats given.
 * Nothing moves unless the visitor acts. Back, next and the arrow keys turn
 * the pile; a treat turns it forward once, wiggles her rear and twitches her
 * ears. Each animation carries `data-motion` (a transition, `data-fade`), so
 * reduced motion changes the print at once.
 */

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
  /** Prints that have been, or are, one of the three that show; one a print. */
  seen: readonly boolean[];
}

type Action = "next" | "prev" | "treat";

/** The prints at the top three places: all that can be seen. */
const showing = (top: number, seen: readonly boolean[]) =>
  seen.map(
    (was, index) => was || (index - top + seen.length) % seen.length < 3
  );

function reduce(pile: Pile, action: Action): Pile {
  const count = pile.seen.length;
  const forward = action !== "prev";
  const top = (pile.top + (forward ? 1 : count - 1)) % count;
  return {
    top,
    step: pile.step + 1,
    way: forward ? "next" : "prev",
    treats: pile.treats + (action === "treat" ? 1 : 0),
    seen: showing(top, pile.seen),
  };
}

const start = (count: number): Pile => ({
  top: 0,
  step: 0,
  way: "none",
  treats: 0,
  seen: showing(0, Array<boolean>(count).fill(false)),
});

/** How many places print `index` lies below the top. */
const depth = (pile: Pile, index: number) =>
  (index - pile.top + pile.seen.length) % pile.seen.length;

/**
 * The print that moved on the last turn: forward, the one now at the back
 * tucks away; back, the one now on top untucks. 300 ms, as the boards run it.
 */
function moved(pile: Pile, index: number): string {
  const which = pile.step % 2 ? "a" : "b";
  const d = depth(pile, index);
  if (pile.way === "next" && d === pile.seen.length - 1)
    return `tuck-${which} 300ms ease-in-out`;
  if (pile.way === "prev" && d === 0)
    return `untuck-${which} 300ms ease-in-out`;
  return "none";
}

const never = () => () => {};
const NOT_YET = () => "";

/** Her birthday, as the year, month (1 to 12) and day it is worked from. */
interface Born {
  year: number;
  month: number;
  day: number;
}

/**
 * Her age: the whole days from her birthday to the visitor's calendar date,
 * both as UTC midnights of a date, over 365.25, to two decimals. Worked out
 * in the browser only, once, with no timer.
 */
function age({ year, month, day }: Born): string {
  const now = new Date();
  const days =
    (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) -
      Date.UTC(year, month - 1, day)) /
    86_400_000;
  return `${(days / 365.25).toFixed(2)} years old`;
}

const ICON_BUTTON =
  "box-border inline-flex size-11 appearance-none items-center justify-center rounded-control border border-ink bg-transparent p-0 text-ink [font:revert]";

export function HollyPile({
  prints,
  born,
  bornTitle,
  groupLabel,
  treatLabel,
  bridge,
  phoneHeading,
  about,
  breed,
  rates,
  prevIcon,
  nextIcon,
  corgi,
}: {
  prints: readonly HollyPrint[];
  born: Born;
  bornTitle: string;
  groupLabel: string;
  treatLabel: string;
  /** The "And" from "The two of us". */
  bridge: ReactNode;
  /** The title and role where a phone reads them. */
  phoneHeading: ReactNode;
  /** The title and role where a desktop reads them, then the owner's copy. */
  about: ReactNode;
  /** Breed and its value, then Age's term. */
  breed: ReactNode;
  rates: ReactNode;
  prevIcon: ReactNode;
  nextIcon: ReactNode;
  /** Her drawing's lines, for the frame that moves them. */
  corgi: { body: ReactNode; earLines: ReactNode; dots: ReactNode };
}) {
  const [pile, dispatch] = useReducer(reduce, prints.length, start);
  // Worked out once, after mount: a later render (a turn of the pile) never
  // recomputes it, so it only changes on a reload.
  const [once] = useState(() => {
    let years: string | undefined;
    return () => (years ??= age(born));
  });
  const years = useSyncExternalStore(never, once, NOT_YET);

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    dispatch(event.key === "ArrowRight" ? "next" : "prev");
  };

  const count = prints.length;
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
      {bridge}
      <div className="flex flex-col items-center md:mt-1 md:grid md:grid-cols-[13rem_minmax(0,1fr)_15rem] md:items-start md:gap-12">
        {phoneHeading}
        <div className="mt-5 flex flex-col items-center gap-3 md:mt-0">
          <div
            role="group"
            aria-label={groupLabel}
            tabIndex={0}
            onKeyDown={onKey}
            className="relative isolate size-48 rounded-holly md:size-52"
          >
            {prints.map((print, index) => {
              const d = depth(pile, index);
              const style: CSSProperties = {
                objectPosition: print.position,
                zIndex: count - d,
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
              {prevIcon}
            </button>
            <p
              aria-live="polite"
              className="m-0 min-w-[3.25rem] text-center text-small font-semibold tabular-nums"
            >
              {pile.top + 1} / {count}
            </p>
            <button
              type="button"
              aria-label="Next photo of Holly"
              onClick={() => dispatch("next")}
              className={ICON_BUTTON}
            >
              {nextIcon}
            </button>
          </div>
        </div>
        <div>
          {about}
          <div className="flex justify-center md:block">
            <dl className="mt-4 grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-4 gap-y-1 text-left text-small">
              {breed}
              <dd title={bornTitle} className="m-0 tabular-nums">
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
          <CorgiFrame
            className="w-[9.5rem] md:w-44"
            wiggle={wiggle}
            ears={ears}
            {...corgi}
          />
          {rates}
          <button
            type="button"
            onClick={() => dispatch("treat")}
            className="box-border inline-flex min-h-11 appearance-none items-center justify-center rounded-pill border border-ink bg-transparent px-[1.125rem] font-[inherit] text-small font-semibold text-ink"
          >
            {treatLabel}
          </button>
          <p aria-live="polite" className="m-0 text-small tabular-nums">
            Treats today: {pile.treats}
          </p>
        </div>
      </div>
    </section>
  );
}
