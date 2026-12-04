import type { BlogPost } from "@/types";
import { PEOPLE } from "@/content/people";
import { photoProps } from "@/lib/image-loader";
import { dayMonthYear, type Entry } from "./body";
import { Body, Inline, LINK, Prose } from "./mdx";
import type { Writing } from "./posts";

export const SECTION =
  "px-4 pt-12 md:mx-auto md:box-content md:max-w-page md:px-10 md:pt-20";
const H2 = "text-section-phone font-semibold md:text-section";

/** "Why we built it": the Project Overview, beside its title at 1440. */
export function Why({ md }: { md: string }) {
  return (
    <section
      aria-labelledby="why-title"
      data-board-section="case/why"
      className={SECTION}
    >
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] md:gap-8">
        <h2 id="why-title" className={H2}>
          Why we built it
        </h2>
        <div className="text-copy md:text-[1.125rem] md:leading-[1.875rem]">
          <Body md={md} />
        </div>
      </div>
    </section>
  );
}

export interface Panel {
  who: "seth" | "christine";
  heading: string;
  items: string[];
}

/** "Who did what": the build and break lists in one frame, as "The two of us" is drawn. */
export function Who({ panels }: { panels: Panel[] }) {
  const two = panels.length > 1;
  return (
    <section
      aria-label="Who did what"
      data-board-section="case/who"
      className={SECTION}
    >
      <div
        className={`rounded-person border border-ink bg-plate ${two ? "md:grid md:grid-cols-[minmax(0,1fr)_1px_minmax(0,1fr)]" : ""}`}
      >
        {panels.map((panel, i) => {
          const person = PEOPLE.find((p) => p.id === panel.who)!;
          return (
            <PanelView
              key={panel.who}
              panel={panel}
              person={person}
              rule={i > 0}
            />
          );
        })}
      </div>
    </section>
  );
}

/**
 * A person's photo as the `<img>` next/image renders, resolved here on the
 * server through lib/image-loader, so neither the photo manifest nor the
 * variant lookup ships to the client (PRV-37). The attributes and their order
 * match `<Image>` exactly.
 */
function Photo({ person }: { person: (typeof PEOPLE)[number] }) {
  const props = photoProps({
    src: person.photo.src,
    alt: person.photo.alt,
    width: 600,
    height: 600,
    sizes: "3.5rem",
    // next/image hides alt text with a transparent colour; the frame takes
    // the text colour.
    style: { color: "inherit" },
    className:
      "box-border block size-14 flex-none rounded-tag border border-rule bg-peek object-cover object-[50%_35%]",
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

function PanelView({
  panel,
  person,
  rule,
}: {
  panel: Panel;
  person: (typeof PEOPLE)[number];
  rule: boolean;
}) {
  return (
    <>
      {rule && (
        <div
          aria-hidden="true"
          className="mx-6 h-px bg-ink md:mx-0 md:my-10 md:h-auto"
        />
      )}
      <div className="min-w-0 p-6 md:p-10">
        <div className="flex items-center gap-4">
          <Photo person={person} />
          <div>
            <h2 className="text-[1.375rem] leading-8 font-semibold tracking-[-0.015em] md:text-[1.625rem]">
              {panel.heading}
            </h2>
            <p className="text-small">
              <a href={`/${person.id}`} className={`${LINK} font-semibold`}>
                {`More about ${person.firstName}`}
              </a>
            </p>
          </div>
        </div>
        <ul className="mt-5 border-b border-rule text-small">
          {panel.items.map((item) => (
            <li key={item} className="border-t border-rule py-2.5">
              <Inline md={item} />
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

/** "What it does": the features, two columns at 1440. */
export function Does({ entries }: { entries: Entry[] }) {
  return (
    <section
      aria-labelledby="does-title"
      data-board-section="case/does"
      className={SECTION}
    >
      <h2 id="does-title" className={H2}>
        What it does
      </h2>
      <dl className="mt-5 grid grid-cols-1 border-b border-rule text-small md:grid-cols-2 md:gap-x-12">
        {entries.map((entry) => (
          <div key={entry.name} className="border-t border-rule py-4">
            <dt className="font-semibold">
              <Inline md={entry.name} />
            </dt>
            <dd className="mt-0.5 text-muted">
              <Inline md={entry.text} />
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** "Stack": one labelled line per layer. */
export function Stack({ entries }: { entries: Entry[] }) {
  return (
    <section
      aria-labelledby="stack-title"
      data-board-section="case/stack"
      className={SECTION}
    >
      <h2 id="stack-title" className={H2}>
        Stack
      </h2>
      <dl className="mt-5 border-b border-rule text-small">
        {entries.map((entry) => (
          <div
            key={entry.name}
            className="grid grid-cols-1 gap-0.5 border-t border-rule py-3.5 md:grid-cols-[minmax(0,3fr)_minmax(0,9fr)] md:gap-8"
          >
            <dt className="font-semibold">
              <Inline md={entry.name} />
            </dt>
            <dd>
              <Inline md={entry.text} />
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** A part of the file the board does not draw, under its own heading. */
export function Extra({ heading, md }: { heading?: string; md: string }) {
  return (
    <section data-case-extra="" className={SECTION}>
      {heading && <h2 className={`${H2} mb-5`}>{heading}</h2>}
      <Prose md={md} />
    </section>
  );
}

/** "Writing about": the newest work posts and the count of all of them. */
export function Posts({
  title,
  slug,
  writing,
}: {
  title: string;
  slug: string;
  writing: Writing;
}) {
  return (
    <section
      aria-labelledby="posts-title"
      data-board-section="case/posts"
      className={SECTION}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2">
        <h2 id="posts-title" className={H2}>
          {`Writing about ${title}`}
        </h2>
        <a
          href={`/blog/work?project=${slug}`}
          className={`${LINK} text-small font-semibold`}
        >
          {`All ${writing.total} ${writing.total === 1 ? "post" : "posts"}`}
        </a>
      </div>
      <ol className="mt-5 list-none border-b border-rule p-0">
        {writing.rows.map((post: BlogPost) => (
          <li
            key={post.slug}
            className="grid grid-cols-1 gap-0.5 border-t border-rule py-4 md:grid-cols-[9rem_minmax(0,1fr)] md:gap-8"
          >
            <p className="text-small tabular-nums text-muted">
              {dayMonthYear(post.date)}
            </p>
            <p>
              <a
                href={`/blog/${post.slug}`}
                className="font-display text-[1.125rem] leading-[1.625rem] font-semibold no-underline"
              >
                {post.title}
              </a>
            </p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Step({ dir, name }: { dir: "previous" | "next"; name: string }) {
  const back = dir === "previous";
  return (
    <>
      <span
        className={`flex items-center gap-1.5 text-[0.875rem] leading-5 text-muted ${back ? "" : "md:justify-end"}`}
      >
        {back && <Arrow d="M16 10H4M9 5L4 10L9 15" />}
        {back ? "Previous project" : "Next project"}
        {!back && <Arrow d="M4 10H16M11 5L16 10L11 15" />}
      </span>
      <span className="mt-1 block font-display text-[1.5rem] leading-8 font-semibold tracking-[-0.015em] md:text-[2rem] md:leading-10">
        {name}
      </span>
    </>
  );
}

function Arrow({ d }: { d: string }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 20 20"
      fill="none"
      className="flex-none"
    >
      <path
        d={d}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Previous and next project, in the board's Every project order. */
export function More({
  previous,
  next,
}: {
  previous: { slug: string; name: string };
  next: { slug: string; name: string };
}) {
  return (
    <nav
      aria-label="More projects"
      data-board-section="case/more"
      className={SECTION}
    >
      <div className="grid grid-cols-1 gap-5 border-t-2 border-ink pt-5 md:grid-cols-2 md:gap-12">
        <a
          href={`/work/${previous.slug}`}
          className="block no-underline"
          rel="prev"
        >
          <Step dir="previous" name={previous.name} />
        </a>
        <a
          href={`/work/${next.slug}`}
          className="block no-underline md:text-right"
          rel="next"
        >
          <Step dir="next" name={next.name} />
        </a>
      </div>
    </nav>
  );
}

/** The contact call, drawn at 1440 only. */
export function ContactCall() {
  return (
    <section
      aria-labelledby="contact-title"
      data-board-section="case/contact"
      className="hidden md:mx-auto md:box-content md:block md:max-w-page md:px-10 md:py-24"
    >
      <div className="grid grid-cols-[minmax(0,7fr)_minmax(0,5fr)] items-end gap-16">
        <h2
          id="contact-title"
          className="text-[3rem] leading-[3.25rem] font-semibold tracking-[-0.025em]"
        >
          Got something you want built? Or broken?
        </h2>
        <div>
          <p>
            {
              "Tell us about the idea, even if it's half of one. If you're hiring for a role, email "
            }
            <a href="/seth" className={LINK}>
              Seth
            </a>
            {" or "}
            <a href="/christine" className={LINK}>
              Christine
            </a>
            {" directly."}
          </p>
          <a
            href="/contact"
            className="mt-5 inline-flex min-h-12 items-center rounded-control bg-ink px-[1.375rem] text-small font-semibold text-gallery no-underline"
          >
            Start a project
          </a>
        </div>
      </div>
    </section>
  );
}
