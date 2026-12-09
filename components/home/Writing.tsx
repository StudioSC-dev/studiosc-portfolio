/** The board's arrow, 28px on desktop and 22px on a phone. */
function Arrow() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      className="size-[1.375rem] flex-none md:size-7"
    >
      <path
        d="M4 10H16M11 5L16 10L11 15"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const DOORS = [
  {
    href: "/blog/work",
    title: "How we build",
    line: "Notes from the projects on this page",
  },
  {
    href: "/blog/life",
    title: "Off the clock",
    line: "Trips, food, Holly, and whatever we got up to lately",
  },
] as const;

/**
 * Writing (range-light-desktop, range-phone): two doors into the blog, the
 * work and everything else.
 */
export function Writing() {
  return (
    <section
      aria-labelledby="writing-title"
      data-board-section="home/writing"
      className="px-4 pt-12 text-center md:mx-auto md:box-content md:max-w-page md:px-10 md:pt-20 md:text-left"
    >
      <h2
        id="writing-title"
        className="text-section-phone font-semibold md:text-section"
      >
        Writing
      </h2>
      <div className="mt-4 grid grid-cols-1 gap-6 md:mt-5 md:grid-cols-2 md:gap-12">
        {DOORS.map((door) => (
          <a
            key={door.href}
            href={door.href}
            className="block border-t-2 border-ink pt-4 text-ink no-underline md:pt-5"
          >
            <span className="flex items-center justify-center gap-2 text-person-phone font-semibold md:justify-start md:gap-3 md:text-person">
              {door.title}
              <Arrow />
            </span>
            <span className="mt-1 block text-copy leading-6 text-muted md:mt-1.5 md:text-[1.0625rem] md:leading-[1.625rem]">
              {door.line}
            </span>
          </a>
        ))}
      </div>
    </section>
  );
}
