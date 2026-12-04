import { Fragment } from "react";
import { preload } from "react-dom";
import type { ImgProps } from "next/dist/shared/lib/get-img-props";
import Gallery, { type GalleryPhoto } from "@/components/gallery/Gallery";
import { OPENER_DOTS, PHONE_DOTS } from "@/components/range/dots";
import { PEOPLE, type Person, type ProfileProject } from "@/content/people";
import { photoProps, variantsOf } from "@/lib/image-loader";
import { STATUSES } from "@/lib/statuses";

/**
 * A person's own page, as range-profile-seth-desktop and
 * range-profile-christine-desktop draw it at 1440 and pages-seth-phone and
 * pages-christine-phone at 390: who, how to reach them, then the work and the
 * record, the photos, the skills and the other half of StudioSC. Every row is
 * checked as `<person>/<section>` in docs/boards/sections.json.
 */

const LINK =
  "text-ink underline decoration-1 underline-offset-[0.2em] hover:text-muted";

const BUTTON =
  "box-border inline-flex min-h-12 items-center justify-center gap-2 rounded-control px-5 text-small font-semibold no-underline";

/** A section's outer frame: the page container with the board's top space. */
const SECTION = "box-content mx-auto max-w-page px-4 pt-12 md:px-10 md:pt-20";

const H2 =
  "m-0 text-section-phone font-semibold tracking-[-0.015em] md:text-section";

const LIST = "m-0 mt-5 list-none border-b border-rule p-0";

const ROW = "border-t border-rule";

/** A photo's intrinsic size: its widest committed variant. */
function intrinsic(src: string) {
  const widest = variantsOf(src).at(-1)!;
  return { width: widest.width, height: widest.height };
}

/**
 * A photo as the `<img>` next/image renders, from props photoProps() resolved
 * here on the server, attributes in next/image's order: the photo manifest,
 * the variant lookup and next/image's client component stay off the client
 * (PRV-37).
 */
function Photo({ props }: { props: ImgProps }) {
  const {
    fetchPriority,
    loading,
    width,
    height,
    decoding,
    className,
    style,
    sizes,
    srcSet,
    src,
    ...rest
  } = props;
  return (
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text -- photoProps() is next/image's own output, alt included
    <img
      {...rest}
      fetchPriority={fetchPriority}
      loading={loading}
      width={width}
      height={height}
      decoding={decoding}
      data-nimg="1"
      className={className}
      style={style}
      sizes={sizes}
      srcSet={srcSet}
      src={src}
    />
  );
}

/** The large gallery photo's and the thumbnail's `<img>` props for `src`. */
function galleryImages(src: string) {
  const resolve = (sizes: string) =>
    photoProps({
      src,
      alt: "",
      ...intrinsic(src),
      sizes,
      style: { color: "inherit" },
    });
  return {
    image: resolve("(min-width: 768px) 40rem, 100vw"),
    thumb: resolve("(min-width: 768px) 4.5rem, 3rem"),
  };
}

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
        style={{ stroke: "var(--accent)" }}
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function Title({ person }: { person: Person }) {
  const portrait = photoProps({
    src: person.photo.src,
    alt: person.photo.alt,
    width: 600,
    height: 600,
    priority: true,
    sizes: "(min-width: 768px) 15rem, 9rem",
    // next/image hides alt text with a transparent colour; the board's
    // photo frame takes the text colour.
    style: { color: "inherit" },
    className:
      "-order-1 box-border block size-36 rounded-tag border border-rule bg-peek object-cover object-[50%_35%] md:order-none md:size-60",
  });
  // The preload next/image adds for a `priority` photo.
  preload(portrait.src!, {
    as: "image",
    imageSrcSet: portrait.srcSet,
    imageSizes: portrait.sizes,
    fetchPriority: portrait.fetchPriority,
  });
  return (
    <section
      aria-labelledby="person-name"
      data-board-section={`${person.id}/title`}
      className="relative"
    >
      <Dots
        d={OPENER_DOTS}
        width={220}
        height={620}
        className="hidden md:block"
      />
      <Dots d={PHONE_DOTS} width={120} height={200} className="md:hidden" />
      <div className="relative box-content mx-auto grid max-w-page grid-cols-[minmax(0,1fr)] items-start gap-6 px-4 pt-6 md:grid-cols-[minmax(0,1fr)_15rem] md:items-end md:gap-16 md:px-10 md:pt-12">
        <div>
          <h1
            id="person-name"
            className="m-0 text-display-phone font-semibold md:text-display"
          >
            {person.name}
          </h1>
          <p className="mt-3 font-display text-[1.25rem] leading-7 font-semibold text-accent md:text-[1.75rem] md:leading-9">
            {person.role}
          </p>
          {person.profile.headline && (
            <p className="mt-1 text-[1rem] leading-6 font-medium md:text-[1.125rem] md:leading-7">
              {person.profile.headline}
            </p>
          )}
          <p className="mt-1 text-[1.0625rem] leading-[1.625rem] text-muted">
            {person.fact}
          </p>
          <p className="mt-5 max-w-[40rem] text-[1.0625rem] leading-[1.625rem] md:mt-6 md:text-[1.125rem] md:leading-7">
            {person.pitch}
          </p>
          <p className="mt-4 text-copy">
            <span className="text-muted">Open to</span>{" "}
            <strong className="font-semibold">{person.openTo}</strong>
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-3 text-small font-semibold">
            {person.cv.ready && (
              <a
                href={person.cv.path}
                className={`${BUTTON} bg-ink text-gallery`}
              >
                <DownloadIcon />
                Download CV (PDF)
              </a>
            )}
            <a
              href={`mailto:${person.email}`}
              className={`${BUTTON} border border-ink text-ink`}
            >
              Email {person.firstName}
            </a>
            <a href={person.linkedIn} className={LINK}>
              LinkedIn
            </a>
            <a href={person.gitHub} className={LINK}>
              GitHub
            </a>
          </div>
        </div>
        <Photo props={portrait} />
      </div>
    </section>
  );
}

function Details({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="m-0 grid grid-cols-[6rem_minmax(0,1fr)] gap-x-4 gap-y-1 text-small">
      {rows.map(([label, value]) => (
        <Fragment key={label}>
          <dt className="text-muted">{label}</dt>
          <dd className="m-0">{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

const PROJECT_TITLE =
  "m-0 text-[1.375rem] leading-7 font-semibold tracking-[-0.015em] md:text-[1.625rem] md:leading-8";

/** One row of Selected work or Client work. */
function ProjectRow({ project }: { project: ProfileProject }) {
  const link = project.href ?? project.url;
  const title = link ? (
    <a href={link} className="no-underline">
      {project.title}
    </a>
  ) : (
    project.title
  );
  return (
    <li
      className={`${ROW} grid gap-3 py-5 md:grid-cols-[minmax(0,4fr)_minmax(0,5fr)_minmax(0,3fr)] md:gap-8 md:py-7`}
    >
      <div className="flex items-start gap-3.5">
        {project.swatch ? (
          <span
            aria-hidden="true"
            style={{ background: project.swatch }}
            className="mt-2 size-3.5 flex-none rounded-[2px] shadow-[0_0_0_1px_var(--rule)]"
          />
        ) : (
          <span
            aria-hidden="true"
            className="mt-2 box-border size-3.5 flex-none rounded-[2px] border-[1.5px] border-ink"
          />
        )}
        {project.status ? (
          <div>
            <h3 className={PROJECT_TITLE}>{title}</h3>
            <p
              data-status={project.status}
              className="mt-1 text-[0.875rem] leading-5 font-semibold"
            >
              {STATUSES[project.status].plateLabel}
            </p>
          </div>
        ) : (
          <h3 className={PROJECT_TITLE}>{title}</h3>
        )}
      </div>
      <div>
        <p className="m-0">{project.text}</p>
        {project.latest && (
          <p className="mt-2 text-small font-semibold">
            <a href={project.latest.href} className={LINK}>
              {project.latest.label}
            </a>
          </p>
        )}
      </div>
      <Details rows={project.details} />
    </li>
  );
}

function ProjectSection({
  person,
  section,
  titleId,
  title,
  projects,
}: {
  person: Person;
  section: "work" | "clients";
  titleId: string;
  title: string;
  projects: ProfileProject[];
}) {
  return (
    <section
      aria-labelledby={titleId}
      data-board-section={`${person.id}/${section}`}
      className={SECTION}
    >
      <h2 id={titleId} className={H2}>
        {title}
      </h2>
      <ol className={LIST}>
        {projects.map((project) => (
          <ProjectRow key={project.title} project={project} />
        ))}
      </ol>
    </section>
  );
}

function Highlights({ person }: { person: Person }) {
  const { profile } = person;
  return (
    <section
      aria-labelledby="hl-title"
      data-board-section={`${person.id}/highlights`}
      className={SECTION}
    >
      <h2 id="hl-title" className={H2}>
        Highlights
      </h2>
      <ol className={LIST}>
        {profile.highlights.map((role) => (
          <li
            key={role.title}
            className={`${ROW} grid gap-1.5 py-5 md:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] md:gap-8 md:py-6`}
          >
            <div>
              <h3 className="m-0 text-title font-semibold">{role.title}</h3>
              <p className="mt-1 text-small text-muted tabular-nums">
                {role.dates}
              </p>
            </div>
            <p className="m-0 text-[1.0625rem] leading-7">{role.text}</p>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-small text-muted">
        {`${profile.earlier} `}
        <a href={person.cv.path} className={LINK}>
          The full history is in the CV.
        </a>
      </p>
      <p className="mt-2 text-small">
        <span className="text-muted">Education</span>{" "}
        <strong className="font-semibold">{profile.education}</strong>
      </p>
    </section>
  );
}

function Photos({ person }: { person: Person }) {
  const photos: GalleryPhoto[] = person.profile.gallery.map((photo) => ({
    ...galleryImages(photo.src),
    alt: photo.alt,
    caption: photo.caption,
  }));
  return (
    <section
      aria-labelledby="photos-title"
      data-board-section={`${person.id}/photos`}
      className={SECTION}
    >
      <h2 id="photos-title" className={H2}>
        Photos
      </h2>
      <Gallery photos={photos} />
    </section>
  );
}

function Skills({ person }: { person: Person }) {
  return (
    <section
      aria-labelledby="skills-title"
      data-board-section={`${person.id}/skills`}
      className={SECTION}
    >
      <h2 id="skills-title" className={H2}>
        Skills
      </h2>
      <dl className="m-0 mt-5 border-b border-rule text-copy">
        {person.profile.skills.map((group) => (
          <div
            key={group.label}
            className={`${ROW} grid gap-0.5 py-3.5 md:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] md:gap-8 md:py-4`}
          >
            <dt className="font-semibold">{group.label}</dt>
            <dd className="m-0">{group.items}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Other({ person }: { person: Person }) {
  const other = PEOPLE.find((p) => p.id !== person.id)!;
  const { holly } = person.profile;
  return (
    <section
      aria-label={other.firstName}
      data-board-section={`${person.id}/other`}
      className={`${SECTION} md:pb-24`}
    >
      <figure className="mx-auto mb-8 w-56 md:mx-0 md:mb-12 md:w-64">
        <Photo
          props={photoProps({
            src: holly.src,
            alt: holly.alt,
            ...intrinsic(holly.src),
            sizes: "(min-width: 768px) 16rem, 14rem",
            style: { color: "inherit" },
            className:
              "box-border block h-[17.5rem] w-56 rounded-tag border border-rule bg-peek object-cover object-[50%_40%] md:h-80 md:w-64",
          })}
        />
        <figcaption className="mt-2 text-[0.875rem] leading-5 text-muted">
          {holly.caption}
        </figcaption>
      </figure>
      <p className="m-0 border-t-2 border-ink pt-8 font-display text-[1.5rem] leading-8 font-semibold tracking-[-0.015em] md:text-[2.5rem] md:leading-12 md:tracking-[-0.02em]">
        {`${person.profile.closing} `}
        <a href={`/${other.id}`} className={LINK}>
          Meet {other.firstName}
        </a>
      </p>
    </section>
  );
}

export default function Profile({ person }: { person: Person }) {
  const { profile } = person;
  return (
    <>
      <Title person={person} />
      <ProjectSection
        person={person}
        section="work"
        titleId="work-title"
        title="Selected work"
        projects={profile.work}
      />
      {profile.clients.length > 0 && (
        <ProjectSection
          person={person}
          section="clients"
          titleId="clients-title"
          title="Client work"
          projects={profile.clients}
        />
      )}
      <Highlights person={person} />
      <Photos person={person} />
      <Skills person={person} />
      <Other person={person} />
    </>
  );
}
