import type { Metadata } from "next";
import { getBlogPostsByCategory } from "@/lib/mdx";
import LifeList from "@/components/blog/LifeList";
import WritingPage from "@/components/blog/WritingPage";
import { WRITING_VIEWS } from "@/components/blog/writing";

const view = WRITING_VIEWS.life;

export const metadata: Metadata = {
  title: view.title,
  description: view.lead,
};

/** "Off the clock": the life posts, each led by its cover photo. */
export default async function LifeWritingPage() {
  const posts = await getBlogPostsByCategory("life");
  return (
    <WritingPage category="life">
      <LifeList posts={posts} />
    </WritingPage>
  );
}
