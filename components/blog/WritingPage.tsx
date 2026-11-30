import type { ReactNode } from "react";
import Dots from "./Dots";
import WritingNav from "./WritingNav";
import { WRITING_VIEWS } from "./writing";
import type { PostCategory } from "@/lib/posts-schema";

/**
 * A Writing list's frame, as `pages-blog-work-*` and `pages-blog-life-*` draw
 * it: the dots, the two view links, the h1 and its line, then the list.
 */
export default function WritingPage({
  category,
  children,
}: {
  category: PostCategory;
  children: ReactNode;
}) {
  const view = WRITING_VIEWS[category];
  return (
    <section
      aria-labelledby="blog-title"
      data-board-section={`blog-${category}/list`}
      className="relative px-4 pt-6 md:p-0"
    >
      <Dots />
      <div
        className={`relative md:mx-auto md:box-content md:max-w-page md:px-10 md:pt-12 ${
          category === "life" ? "md:pb-24" : ""
        }`}
      >
        <WritingNav current={category} />
        <div data-page-header>
          <h1
            id="blog-title"
            className="m-0 mt-5 text-display-phone font-semibold md:mt-6 md:text-display"
          >
            {view.title}
          </h1>
          <p className="m-0 mt-2 text-[1.0625rem] leading-[1.625rem] text-muted md:mt-4 md:text-[1.25rem] md:leading-[1.875rem]">
            {view.lead}
          </p>
        </div>
        {children}
      </div>
    </section>
  );
}
