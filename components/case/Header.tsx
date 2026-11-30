import type { ReactNode } from "react";
import Link from "next/link";
import type { Project } from "@/types";
import StatusText from "@/components/ui/StatusText";
import { STATUSES } from "@/lib/statuses";
import { OPENER_DOTS, PHONE_DOTS } from "@/components/range/dots";
import { displayTitle, BOARD_COPY } from "./board-copy";
import { joinNames, monthYear } from "./body";

/** The swatch beside "Case study": the project's own colour where a board draws one. */
const SWATCH: Record<string, string> = {
  tallyandtrace: "var(--frag-tt-band)",
  "central-command": "var(--frag-cc-accent)",
};

const BUTTON =
  "box-border inline-flex min-h-12 items-center justify-center gap-2 rounded-control px-5 text-small font-semibold no-underline";

const LINK =
  "text-ink underline decoration-1 underline-offset-[0.2em] hover:text-muted";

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

function Arrow() {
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
        d="M16 10H4M9 5L4 10L9 15"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function External() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 20 20"
      fill="none"
      className="flex-none"
    >
      <path
        d="M8 4H4.75C4.34 4 4 4.34 4 4.75V15.25C4 15.66 4.34 16 4.75 16H15.25C15.66 16 16 15.66 16 15.25V12M11 4H16V9M16 4L9 11"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The case's opening: the way back, label, title, credit, buttons and the four facts. */
export function CaseHeader({ project }: { project: Project }) {
  const title = displayTitle(project);
  const description =
    BOARD_COPY[project.slug]?.description ?? project.description;
  // "In QA with Christine": the set's word, then the words the board adds.
  const { label, plateLabel } = STATUSES[project.status];
  const suffix = plateLabel.startsWith(label)
    ? plateLabel.slice(label.length).trim()
    : "";
  const status = plateLabel.startsWith(label) ? (
    <>
      <StatusText status={project.status} />
      {/* A no-break space joins the board's words to the status word, so the
          cell reads "In QA with Christine" while the word stays its one status. */}
      {suffix ? `\u00a0${suffix}` : null}
    </>
  ) : (
    plateLabel
  );
  const facts: [string, ReactNode][] = [
    ["Status", status],
    ["Started", monthYear(project.date)],
    ["Stack", joinNames(project.builtWith)],
    ["Runs on", project.runsOn ? joinNames(project.runsOn) : "Not specified"],
  ];
  return (
    <section
      aria-labelledby="case-title"
      data-board-section="case/title"
      className="relative px-4 pt-2 md:p-0"
    >
      <Dots
        d={OPENER_DOTS}
        width={220}
        height={620}
        className="hidden md:block"
      />
      <Dots d={PHONE_DOTS} width={120} height={200} className="md:hidden" />
      <div className="relative md:mx-auto md:box-content md:max-w-page md:px-10 md:pt-6">
        <Link
          href="/work"
          className="inline-flex min-h-11 items-center gap-1.5 text-small font-semibold no-underline"
        >
          <Arrow />
          Every project
        </Link>
        <div className="md:mt-6 md:grid md:grid-cols-[minmax(0,8fr)_minmax(0,4fr)] md:items-end md:gap-x-16">
          <div>
            <div className="mt-4 flex items-center gap-3 md:mt-0">
              <span
                aria-hidden="true"
                className="size-3.5 flex-none rounded-[2px] shadow-[0_0_0_1px_var(--rule)]"
                style={{ background: SWATCH[project.slug] ?? "var(--ink)" }}
              />
              <span className="text-[0.875rem] leading-5 font-semibold text-muted md:text-small md:leading-6">
                Case study
              </span>
            </div>
            <h1
              id="case-title"
              className="mt-2 text-display-phone font-semibold md:mt-3 md:text-display"
            >
              {title}
            </h1>
            <p className="mt-3 text-[1.0625rem] leading-[1.625rem] md:mt-5 md:max-w-[40rem] md:text-[1.25rem] md:leading-[1.875rem]">
              {description}
            </p>
            <p className="mt-5 text-small font-semibold">
              {"Built by "}
              <a href="/seth" className={LINK}>
                Seth
              </a>
              {" · Tested by "}
              <a href="/christine" className={LINK}>
                Christine
              </a>
            </p>
            {(project.liveUrl || project.githubUrl) && (
              <div className="mt-6 flex flex-wrap items-center gap-3">
                {project.liveUrl && (
                  <a
                    href={project.liveUrl}
                    className={`${BUTTON} bg-ink text-gallery`}
                  >
                    {`Open ${title}`}
                    <External />
                  </a>
                )}
                {project.githubUrl && (
                  <a
                    href={project.githubUrl}
                    className={`${BUTTON} border border-ink text-ink`}
                  >
                    Code on GitHub
                  </a>
                )}
              </div>
            )}
          </div>
          <dl className="mt-6 grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-small md:mt-0">
            {facts.map(([label, value]) => (
              <Fact key={label} label={label} value={value} />
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className={label === "Status" ? "font-semibold" : undefined}>
        {value}
      </dd>
    </>
  );
}
