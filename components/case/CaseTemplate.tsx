import type { BlogPost, Project } from "@/types";
import { BOARD_COPY, displayTitle } from "./board-copy";
import {
  listEntries,
  listItems,
  slotOf,
  splitBody,
  type Entry,
  type Slot,
} from "./body";
import { CaseHeader } from "./Header";
import { Gallery, LeadFrame } from "./Images";
import { neighbours } from "./order";
import { writingAbout } from "./posts";
import {
  ContactCall,
  Does,
  Extra,
  More,
  Posts,
  Stack,
  Who,
  Why,
  type Panel,
} from "./Sections";

interface CaseTemplateProps {
  project: Project & { content?: string };
  /** Every project, for the previous and next links. */
  projects: Pick<Project, "slug" | "title">[];
  /** The blog posts about this project; the template keeps the work ones. */
  posts: BlogPost[];
}

/**
 * The case-study template (pages-case-desktop and pages-case-phone, drawn with
 * Tally & Trace): the header and its four facts, the lead frame, why we built
 * it, who did what, what it does, the gallery, the stack, the writing about
 * it, the previous and next project and the contact call. Each part is built
 * from the case's own file; a part the file lacks is left out, and a part of
 * the file the board does not draw follows as plain prose.
 */
export function CaseTemplate({ project, projects, posts }: CaseTemplateProps) {
  const copy = BOARD_COPY[project.slug] ?? {};
  const { intro, sections } = splitBody(project.content ?? "");

  const slots = new Map<
    Slot,
    { entries?: Entry[]; items?: string[]; md: string }
  >();
  const extras: { heading: string; md: string }[] = [];
  for (const section of sections) {
    const slot = slotOf(section.heading);
    if (slot === "screenshots") continue;
    let usable = false;
    if (slot && !slots.has(slot) && section.body) {
      if (slot === "why") {
        slots.set(slot, { md: section.body });
        usable = true;
      } else if (slot === "build" || slot === "break") {
        const items = listItems(section.body);
        if (items) {
          slots.set(slot, { items, md: section.body });
          usable = true;
        }
      } else {
        const entries = listEntries(section.body);
        if (entries) {
          slots.set(slot, { entries, md: section.body });
          usable = true;
        }
      }
    }
    if (!usable && section.body)
      extras.push({ heading: section.heading, md: section.body });
  }

  const panels: Panel[] = [];
  const build = slots.get("build");
  if (build?.items)
    panels.push({
      who: "seth",
      heading: "What Seth built",
      items: build.items,
    });
  const brk = slots.get("break");
  if (brk?.items)
    panels.push({
      who: "christine",
      heading: "What Christine broke",
      items: brk.items,
    });

  const does = (slots.get("does")?.entries ?? []).filter(
    (e) => !copy.dropFeatures?.includes(e.name)
  );
  const stack = (slots.get("stack")?.entries ?? []).map((e) => ({
    name: e.name,
    text: copy.stack?.[e.name] ?? e.text,
  }));

  const title = displayTitle(project);
  const writing = writingAbout(posts, project.slug);
  const around = neighbours(projects, project.slug);
  const why = slots.get("why");

  return (
    <>
      <CaseHeader project={project} />
      {project.lead && <LeadFrame lead={project.lead} />}
      {intro && !copy.dropIntro && <Extra md={intro} />}
      {why && <Why md={why.md} />}
      {panels.length > 0 && <Who panels={panels} />}
      {does.length > 0 && <Does entries={does} />}
      {project.screenshots && project.screenshots.length > 0 && (
        <Gallery shots={project.screenshots} />
      )}
      {stack.length > 0 && <Stack entries={stack} />}
      {extras.map((extra) => (
        <Extra key={extra.heading} heading={extra.heading} md={extra.md} />
      ))}
      {writing.total > 0 && (
        <Posts title={title} slug={project.slug} writing={writing} />
      )}
      {around && (
        <More
          previous={{
            slug: around.previous.slug,
            name: displayTitle(around.previous),
          }}
          next={{ slug: around.next.slug, name: displayTitle(around.next) }}
        />
      )}
      <ContactCall />
    </>
  );
}
