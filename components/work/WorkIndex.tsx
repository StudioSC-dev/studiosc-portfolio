import FilterGroup from "@/components/ui/FilterGroup";
import { ProjectRow } from "./ProjectRow";
import type { ListedProject } from "./projects";

const OPTIONS = [
  { value: "all", label: "All" },
  { value: "live", label: "Live" },
  { value: "in-qa", label: "In QA" },
  { value: "in-development", label: "In development" },
] as const;

/**
 * Filters the list in place, on the server's own markup: the buttons are in
 * the order of OPTIONS, a row's `data-status` is its status and "Tested by
 * us" has no button, so it shows under All only. A visitor without JavaScript
 * sees every project and All pressed. It is inline, so the filter adds no
 * script request to the first load of every route (the bundler gathers
 * client components into chunks the whole site loads).
 */
const FILTER = `(()=>{const w=document.querySelector("[data-work]"),b=[...w.querySelectorAll("button")],r=[...w.querySelectorAll("li")],o=${JSON.stringify(
  OPTIONS.map((option) => option.value)
)};b.forEach((x,i)=>x.onclick=()=>{let n=0;b.forEach(y=>y.setAttribute("aria-pressed",y==x));r.forEach(y=>{const h=i>0&&y.dataset.status!=o[i];y.hidden=h;n+=!h});w.querySelector("p").textContent=(i?n+" of ":"")+r.length+" projects"})})()`;

/**
 * The filter, the count and the list on /work. Every project is in the first
 * HTML. The pressed button is drawn from `aria-pressed`, which the script
 * moves.
 */
export default function WorkIndex({ projects }: { projects: ListedProject[] }) {
  return (
    <div
      data-work=""
      className="[&_[aria-pressed=false]]:bg-transparent [&_[aria-pressed=false]]:text-ink [&_[aria-pressed=true]]:bg-ink [&_[aria-pressed=true]]:text-gallery"
    >
      <div className="mt-6 md:mt-10 md:flex md:items-center md:justify-between md:gap-8">
        <FilterGroup
          label="Filter by status"
          options={OPTIONS}
          selected="all"
        />
        <p
          aria-live="polite"
          className="m-0 mt-3 text-[0.875rem] leading-5 text-muted md:mt-0 md:text-small md:leading-6"
        >
          {projects.length} projects
        </p>
      </div>
      <ol className="m-0 mt-5 list-none border-b border-rule p-0 md:mt-6">
        {projects.map((project) => (
          <ProjectRow key={project.slug} project={project} />
        ))}
      </ol>
      <script dangerouslySetInnerHTML={{ __html: FILTER }} />
    </div>
  );
}
