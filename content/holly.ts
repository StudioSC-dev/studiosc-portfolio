/**
 * Holly, the studio dog, as the boards word her (range-light-desktop and
 * range-phone "Holly"; pages-404-desktop "Holly ate this page"). The words
 * are the owner's: change a line here and nothing else.
 */

export interface HollyPrint {
  /** The committed variants: `<src>-400.webp` and `<src>-800.webp`. */
  src: string;
  /** What the print shows; read out only while it is on top. */
  alt: string;
  /** Where the square frame crops the photo. */
  position: string;
}

export const HOLLY = {
  name: "Holly",
  role: "Chief Morale Officer",
  /** The owner's copy: one constant, so a variation is one edit. */
  copy: "She hasn't shipped a single feature, but she's basically the first test user of every app. Reviews every release from under the desk. Doesn't mind if her walks are a little off schedule to meet deadlines.",
  breed: "Pembroke Welsh Corgi",
  /** Her birthday, as the year, month (1 to 12) and day it is worked from. */
  born: { year: 2023, month: 7, day: 31 },
  bornTitle: "Born 31 July 2023",
  rates: "Very flexible rates: anything beef or duck will do.",
  treatLabel: "Give Holly a treat",
  groupLabel:
    "Photos of Holly. The left and right arrow keys flip through them.",
} as const;

/** The pile, top print first: collar, chair, garden, nose, side-eye, upside-down. */
export const HOLLY_PRINTS: readonly HollyPrint[] = [
  {
    src: "/img/holly-collar",
    alt: "Holly on the sofa in a red gingham flower collar",
    position: "50% 60%",
  },
  {
    src: "/img/holly-chair",
    alt: "Holly on an outdoor cafe chair with her tongue out",
    position: "45% 50%",
  },
  {
    src: "/img/holly-garden",
    alt: "Holly at a table with a garden behind her",
    position: "50% 40%",
  },
  {
    src: "/img/holly-nose",
    alt: "A wide-angle close-up of Holly's nose",
    position: "50% 65%",
  },
  {
    src: "/img/holly-side-eye",
    alt: "Holly on the sofa giving a side-eye",
    position: "50% 25%",
  },
  {
    src: "/img/holly-upside-down",
    alt: "Holly lying upside down with her teeth showing",
    position: "50% 60%",
  },
];

/** The photo of the three of us, after Holly (PRV-8 makes its variants). */
export const THREE_OF_US = {
  /** A key of scripts/photos/manifest.json. */
  src: "/img/us-three",
  alt: "Seth and Christine on a sofa, mock-shouting at Holly, who sits between them looking away",
  caption: "Sprint planning. Holly abstained.",
} as const;

/** The 404, as pages-404-desktop and pages-404-phone word it. */
export const HOLLY_404 = {
  eyebrow: "404 · Page not found",
  title: "Holly ate this page",
  lead: "It was here a moment ago. Now there's just a corgi looking pleased with herself. The link may be old, or mistyped.",
  home: "Back to the home page",
  work: "Every project",
  writing: "Writing",
} as const;
