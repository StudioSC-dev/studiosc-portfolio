import { photoProps } from "@/lib/image-loader";
import { PEOPLE, type Person } from "@/content/people";

/**
 * "The two of us": one frame on --plate with a 1px ink border, split by an
 * ink rule into the two person panels, stacked on a phone, and the "Or hire
 * us both" line under it (range-light-desktop, range-phone; the same section
 * on pages-about-desktop and pages-about-phone). It holds no group photo.
 */

const LINK =
  "text-ink underline decoration-1 underline-offset-[0.2em] hover:text-muted";

const BUTTON =
  "box-border inline-flex min-h-11 items-center justify-center gap-2 rounded-control px-4 text-small font-semibold no-underline";

function DownloadIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      className="flex-none"
    >
      <path
        d="M9 2.75V11.25M5.25 7.75L9 11.5L12.75 7.75M3.25 14.75H14.75"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * A person's photo as the `<img>` next/image renders, resolved here on the
 * server: the variants come from the photo manifest through lib/image-loader,
 * and neither the manifest, the variant lookup nor next/image's client
 * component ships to the client (PRV-37). The attributes and their order
 * match `<Image>` exactly.
 */
function Photo({ person }: { person: Person }) {
  const props = photoProps({
    src: person.photo.src,
    alt: person.photo.alt,
    width: 600,
    height: 600,
    sizes: "(min-width: 768px) 7rem, 5.5rem",
    // next/image hides alt text with a transparent colour; the board's
    // photo frame takes the text colour.
    style: { color: "inherit" },
    className:
      "box-border block size-[5.5rem] flex-none rounded-tag border border-rule bg-peek object-cover object-[50%_35%] md:size-28",
  });
  const { className, style, sizes, srcSet, src, ...head } = props;
  return (
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text -- photoProps() is next/image's own output, alt included
    <img
      {...head}
      data-nimg="1"
      className={className}
      style={style}
      sizes={sizes}
      srcSet={srcSet}
      src={src}
    />
  );
}

/** Rows the panels share from md up: photo, pitch, "Open to", heading, the work rows, buttons, links. */
const SHARED_ROWS = 6;

function Panel({
  person,
  home,
  workRows,
  column,
}: {
  person: Person;
  home: boolean;
  workRows: number;
  column: string;
}) {
  const nameId = `${person.id}-name`;
  return (
    <article
      id={person.id}
      aria-labelledby={nameId}
      style={{ gridRow: `span ${SHARED_ROWS + workRows}` }}
      className={`flex min-w-0 flex-col px-4 py-6 text-center md:grid md:grid-cols-1 md:grid-rows-subgrid md:p-10 md:text-left ${column}`}
    >
      <div className="flex flex-col items-center gap-5 md:flex-row md:items-end md:self-start">
        <Photo person={person} />
        <div>
          <h3
            id={nameId}
            className="text-person-phone font-semibold md:text-person"
          >
            {person.name}
          </h3>
          <p className="mt-1 text-base leading-6 font-semibold">
            {person.role}
          </p>
          <p className="mt-0.5 text-small text-muted">{person.fact}</p>
        </div>
      </div>
      <p className="mt-5 text-[1.0625rem] leading-[1.625rem] md:self-start">
        {person.pitch}
      </p>
      <p className="mt-4 text-small">
        <span className="text-muted">Open to</span>{" "}
        <strong className="font-semibold">{person.openTo}</strong>
      </p>
      <h4 className="mt-6 text-[0.875rem] leading-5 font-semibold text-muted">
        What I did here
      </h4>
      <ul
        style={{ gridRow: `span ${workRows}` }}
        className="mt-2 border-b border-rule text-left text-small md:grid md:grid-cols-1 md:grid-rows-subgrid"
      >
        {person.work.map((work) => (
          <li key={work.href} className="border-t border-rule py-2.5">
            <a href={work.href} className={`${LINK} font-semibold`}>
              {work.label}
            </a>{" "}
            <span className="text-muted">{work.note}</span>
          </li>
        ))}
      </ul>
      <div className="mt-5 flex flex-col gap-2 text-small font-semibold md:flex-row md:flex-wrap md:items-center md:gap-3 md:self-start">
        {person.cv.ready && (
          <a
            href={person.cv.path}
            data-count={home ? `cv-${person.id}-home` : undefined}
            className={`${BUTTON} bg-ink text-gallery`}
          >
            <DownloadIcon />
            Download CV (PDF)
          </a>
        )}
        <a
          href={`mailto:${person.email}`}
          data-count={home ? `email-${person.id}-home` : undefined}
          className={`${BUTTON} border border-ink text-ink`}
        >
          Email {person.firstName}
        </a>
      </div>
      <p className="mt-4 flex flex-wrap justify-center gap-x-6 gap-y-2 text-small font-semibold md:justify-start">
        <a href={person.linkedIn} className={LINK}>
          LinkedIn
        </a>
        <a href={person.gitHub} className={LINK}>
          GitHub
        </a>
      </p>
    </article>
  );
}

export function TwoOfUs({
  boardSection,
}: {
  /** The fidelity row this instance is checked as (docs/boards/sections.json). */
  boardSection: "home/people" | "about/people";
}) {
  const [first, second] = PEOPLE;
  const home = boardSection === "home/people";
  const workRows = Math.max(first.work.length, second.work.length);
  const rows = SHARED_ROWS + workRows;
  return (
    <section
      id="people"
      aria-labelledby="people-title"
      data-board-section={boardSection}
      className="px-4 pt-12 md:mx-auto md:box-content md:max-w-page md:px-10 md:pt-20"
    >
      {home && (
        // Counted once per home view when it first enters the viewport.
        <div data-reach="" aria-hidden="true" className="h-0" />
      )}
      <h2
        id="people-title"
        className="text-center text-section-phone font-semibold md:text-left md:text-section"
      >
        The two of us
      </h2>
      <div className="mt-4 rounded-person border border-ink bg-plate md:mt-5 md:grid md:grid-cols-[minmax(0,1fr)_1px_minmax(0,1fr)]">
        <Panel
          person={first}
          home={home}
          workRows={workRows}
          column="md:col-start-1"
        />
        <div
          aria-hidden="true"
          style={{ gridRow: `1 / span ${rows}` }}
          className="mx-4 h-px bg-ink md:col-start-2 md:mx-0 md:my-10 md:h-auto"
        />
        <Panel
          person={second}
          home={home}
          workRows={workRows}
          column="md:col-start-3"
        />
      </div>
      <p className="mt-6 text-center font-display text-[1.125rem] leading-6 font-semibold md:text-title md:leading-7">
        <a href="/contact" className={LINK}>
          Or hire us both for your project or idea
        </a>
      </p>
    </section>
  );
}
