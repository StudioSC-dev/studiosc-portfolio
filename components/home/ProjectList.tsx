import Link from "next/link";
import StatusText from "@/components/ui/StatusText";
import type { ListedProject } from "@/components/work/projects";

const LINK =
  "text-ink underline decoration-1 underline-offset-[0.2em] hover:text-muted";

/**
 * Every project, compact (range-light-desktop, range-phone): the section the
 * opener's "Every project" button reaches. Two columns on desktop, one on a
 * phone; each row is the name, the status word and the summary. "All case
 * studies" is drawn at desktop only.
 */
export function ProjectList({ projects }: { projects: ListedProject[] }) {
  return (
    <section
      id="work"
      aria-labelledby="work-title"
      data-board-section="home/work"
      className="px-4 pt-12 md:mx-auto md:box-content md:max-w-page md:px-10 md:pt-20"
    >
      <div className="md:flex md:items-baseline md:justify-between md:gap-8">
        <h2
          id="work-title"
          className="text-center text-section-phone font-semibold md:text-left md:text-section"
        >
          Every project
        </h2>
        <Link
          href="/work"
          className={`hidden text-small font-semibold md:inline ${LINK}`}
        >
          All case studies
        </Link>
      </div>
      <ul className="m-0 mt-4 grid list-none grid-cols-1 border-b border-rule p-0 md:mt-5 md:grid-cols-2 md:gap-x-12">
        {projects.map((project) => (
          <li key={project.slug} className="border-t border-rule py-3.5">
            <p className="m-0 flex items-baseline justify-between gap-4">
              <a
                href={`/work/${project.slug}`}
                className="font-display text-[1.125rem] leading-6 font-semibold text-ink no-underline"
              >
                {project.name}
              </a>
              <StatusText
                status={project.status}
                className="flex-none text-[0.875rem] leading-5 font-semibold"
              />
            </p>
            <p className="m-0 mt-0.5 text-[0.875rem] leading-[1.375rem] text-muted">
              {project.summary}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
