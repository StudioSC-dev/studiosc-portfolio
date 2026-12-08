import type { Metadata } from "next";
import { getProjects } from "@/lib/mdx";
import { ContactCall } from "@/components/home/ContactCall";
import { OPENER_DOTS, PHONE_DOTS } from "@/components/range/dots";
import { listProjects } from "@/components/work/projects";
import WorkIndex from "@/components/work/WorkIndex";

export const metadata: Metadata = {
  title: "Work",
  description:
    "Explore our portfolio of projects, from full-stack applications to quality assurance case studies.",
};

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

/** Every project: the full index, filtered by status (pages-work-desktop, pages-work-phone). */
export default async function WorkPage() {
  const projects = listProjects(await getProjects());

  return (
    <>
      <section
        aria-labelledby="work-title"
        data-board-section="work/list"
        className="relative px-4 pt-6 md:p-0"
      >
        <Dots
          d={OPENER_DOTS}
          width={220}
          height={620}
          className="hidden md:block"
        />
        <Dots d={PHONE_DOTS} width={120} height={200} className="md:hidden" />
        <div className="relative md:mx-auto md:box-content md:max-w-page md:px-10 md:pt-12">
          <h1
            id="work-title"
            className="text-display-phone font-semibold md:text-display"
          >
            Every project
          </h1>
          <p className="mt-3 text-[1.0625rem] leading-[1.625rem] md:mt-5 md:max-w-[40rem] md:text-lead md:leading-7">
            Everything Seth has built and Christine has tested, live or still in
            the works.
          </p>
          {projects.length === 0 ? (
            <p className="mt-10">No projects yet. Check back soon.</p>
          ) : (
            <WorkIndex projects={projects} />
          )}
        </div>
      </section>
      <ContactCall section="work/contact" seth="/seth" christine="/christine" />
    </>
  );
}
