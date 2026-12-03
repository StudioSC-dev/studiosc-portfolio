import { OPENER_DOTS, PHONE_DOTS } from "@/components/range/dots";

/** The dot field, at rest at its theme's --dots-opacity: the Writing boards draw no load fade. */
const DOTS_STYLE = { opacity: "var(--dots-opacity)" } as const;

function Field({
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
      style={DOTS_STYLE}
    >
      <path
        d={d}
        style={{ stroke: "var(--accent)" }}
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** The corner dots the Writing boards draw: the wide field on desktop, the small one on a phone. */
export default function Dots() {
  return (
    <>
      <Field
        d={OPENER_DOTS}
        width={220}
        height={620}
        className="hidden md:block"
      />
      <Field d={PHONE_DOTS} width={120} height={200} className="md:hidden" />
    </>
  );
}
