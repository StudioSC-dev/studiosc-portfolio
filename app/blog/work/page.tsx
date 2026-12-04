import type { Metadata } from "next";
import { getBlogPostsByCategory, getProjects } from "@/lib/mdx";
import FilterFromUrl from "@/components/blog/FilterFromUrl";
import WorkList, { type WorkRow } from "@/components/blog/WorkList";
import WritingPage from "@/components/blog/WritingPage";
import {
  WRITING_VIEWS,
  filterOf,
  postDate,
  projectName,
} from "@/components/blog/writing";

const view = WRITING_VIEWS.work;

export const metadata: Metadata = {
  title: view.title,
  description:
    "How StudioSC builds: notes from Tally & Trace, Central Command, this site and our workflow.",
};

/** "How we build": every work post, newest first, filtered by project. */
export default async function WorkWritingPage() {
  const [posts, projects] = await Promise.all([
    getBlogPostsByCategory("work"),
    getProjects(),
  ]);
  const titles = new Map(projects.map((p) => [p.slug, p.title]));
  const rows: WorkRow[] = posts.map((post) => ({
    slug: post.slug,
    title: post.title,
    description: post.description,
    date: postDate(post.date, "short"),
    filter: filterOf(post),
    project: post.projectSlug
      ? {
          href: `/work/${post.projectSlug}`,
          name: projectName(post.projectSlug, titles.get(post.projectSlug)),
        }
      : undefined,
  }));

  return (
    <WritingPage category="work">
      <WorkList rows={rows} />
      <FilterFromUrl filters={rows.map((row) => row.filter)} />
    </WritingPage>
  );
}
