import { CorgiFrame } from "./CorgiFrame";

/**
 * Holly drawn in line, as range-light-desktop and pages-404-desktop draw her:
 * her lines, in the frame that moves them (CorgiFrame.tsx). The rear wiggles
 * and the ears twitch only when a caller hands in an animation (a treat, or
 * the 404's load moment).
 */

/** Her legs, body and back, inside the rear group. */
export const CORGI_BODY = (
  <>
    <path d="M44 68V77H50M74 71V77H79" />
    <path d="M96 34C80 35 50 35 34 36C22 36 15 45 17 55C18 61 22 65 27 66L28 77H37L37 67C52 69 68 71 80 71L81 77H90L92 68C99 65 104 57 104 48C104 45 105 43 106 42C110 39 114 37 118 35L127 33C131 33 133 30 132 28L120 24C117 20 113 18 108 19C102 20 97 26 96 34Z" />
    <path d="M21 49C23 51 24 54 23 58M100 54C98.5 56 98.5 59 100 61" />
  </>
);

/** Her ears, inside the ear group. */
export const CORGI_EARS = (
  <>
    <path d="M101 23L98 5L108.5 19.5M108.5 19.5L114 3.5L118.5 22" />
    <path d="M103 18L100.5 10.5M113.3 18L113.7 9.5" />
  </>
);

/** Her eye and nose. */
export const CORGI_DOTS = (
  <>
    <circle cx="114" cy="25.5" r="1.3" fill="currentColor" />
    <circle cx="132" cy="28.5" r="1.7" fill="currentColor" />
  </>
);

export function Corgi({
  className,
  wiggle,
  ears,
}: {
  className: string;
  wiggle?: string;
  ears?: string;
}) {
  return (
    <CorgiFrame
      className={className}
      wiggle={wiggle}
      ears={ears}
      body={CORGI_BODY}
      earLines={CORGI_EARS}
      dots={CORGI_DOTS}
    />
  );
}
