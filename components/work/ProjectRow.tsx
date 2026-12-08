import StatusText from "@/components/ui/StatusText";
import type { ListedProject } from "./projects";
import { Preview } from "./Preview";

const LINK =
  "text-ink underline decoration-1 underline-offset-[0.2em] hover:text-muted";

function Swatch({ colour, className }: { colour?: string; className: string }) {
  return (
    <span
      aria-hidden="true"
      className={`box-border size-3 flex-none rounded-[2px] md:size-3.5 ${
        colour ? "" : "border-[1.5px] border-ink"
      } ${className}`}
      style={colour ? { background: colour } : undefined}
    />
  );
}

function Credit({ credit }: { credit: ListedProject["credit"] }) {
  const seth = (
    <a href="/seth" className={LINK}>
      Seth
    </a>
  );
  const christine = (
    <a href="/christine" className={LINK}>
      Christine
    </a>
  );
  if (credit === "test") return <>Tested by {christine}</>;
  if (credit === "next")
    return (
      <>
        Being built by {seth} · {christine} tests it next
      </>
    );
  return (
    <>
      Built by {seth} · Tested by {christine}
    </>
  );
}

/**
 * One project on /work (pages-work-desktop, pages-work-phone): the preview,
 * the name with its status, the summary, stack and credit, and the case study
 * link on desktop. On a phone the same parts run as a row beside the preview.
 */
export function ProjectRow({ project }: { project: ListedProject }) {
  const href = `/work/${project.slug}`;
  return (
    <li
      data-status={project.status}
      className="flex items-start gap-3 border-t border-rule py-5 md:grid md:grid-cols-[11rem_minmax(0,4fr)_minmax(0,6fr)_minmax(0,2fr)] md:items-stretch md:gap-8 md:py-6"
    >
      <Preview image={project.preview} colour={project.colour} />
      <Swatch colour={project.colour} className="mt-[0.4375rem] md:hidden" />
      <div className="min-w-0 flex-1 md:contents">
        {/* The boards draw the title as a heading beside the swatch on
            desktop and as one line with its status on a phone, so each is
            drawn at its own width and the other is not rendered. */}
        <div className="hidden md:flex md:items-start md:gap-3.5">
          <Swatch colour={project.colour} className="mt-2" />
          <div>
            <h2 className="m-0 flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-[1.625rem] leading-8 font-semibold tracking-[-0.015em]">
              <a href={href} className="text-ink no-underline">
                {project.name}
              </a>
            </h2>
            <StatusText
              as="p"
              status={project.status}
              className="m-0 mt-1 text-[0.875rem] leading-5 font-semibold"
            />
          </div>
        </div>
        <p className="m-0 flex items-baseline justify-between gap-3 md:hidden">
          <span className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <a
              href={href}
              className="font-display text-[1.25rem] leading-[1.625rem] font-semibold text-ink no-underline"
            >
              {project.name}
            </a>
          </span>
          <StatusText
            status={project.status}
            className="flex-none text-[0.8125rem] leading-5 font-semibold"
          />
        </p>
        <div>
          <p className="m-0 mt-1 text-[0.9375rem] leading-[1.375rem] md:mt-0 md:text-copy md:leading-[1.625rem]">
            {project.summary}
          </p>
          <p className="m-0 mt-1 text-[0.875rem] leading-5 text-muted md:text-small md:leading-6">
            {project.stack}
          </p>
          <p className="m-0 mt-2 text-[0.875rem] leading-5 font-semibold md:text-small md:leading-6">
            <Credit credit={project.credit} />
          </p>
        </div>
        <p className="m-0 hidden text-right md:block">
          <a
            href={href}
            aria-label={`Case study: ${project.name}`}
            className="inline-flex items-center gap-1.5 text-small font-semibold text-ink"
          >
            Case study
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 20 20"
              fill="none"
              className="flex-none"
            >
              <path
                d="M4 10H16M11 5L16 10L11 15"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </a>
        </p>
      </div>
    </li>
  );
}
