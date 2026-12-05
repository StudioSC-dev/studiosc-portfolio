import type { CSSProperties, ReactNode } from "react";

/**
 * Holly's drawing without its lines: the frame and the two groups that move.
 * The rear wiggles and the ears twitch only when a caller hands in an
 * animation (a treat, or the 404's load moment); each group carries
 * `data-motion`, so reduced motion stops them. The lines come in as `body`,
 * `earLines` and `dots` (Corgi.tsx), so a client caller ships none of them.
 */
export function CorgiFrame({
  className,
  wiggle,
  ears,
  body,
  earLines,
  dots,
}: {
  className: string;
  wiggle?: string;
  ears?: string;
  body: ReactNode;
  earLines: ReactNode;
  dots: ReactNode;
}) {
  const rear: CSSProperties = {
    transformBox: "view-box",
    transformOrigin: "86px 77px",
    animation: wiggle ?? "none",
  };
  const ear: CSSProperties = {
    transformBox: "view-box",
    transformOrigin: "108px 21px",
    animation: ears ?? "none",
  };
  return (
    <svg
      aria-hidden="true"
      viewBox="10 0 130 84"
      fill="none"
      className={`block h-auto overflow-visible text-ink ${className}`}
    >
      <g data-motion="" style={rear}>
        <g
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {body}
          <g data-motion="" style={ear}>
            {earLines}
          </g>
        </g>
        {dots}
      </g>
    </svg>
  );
}
