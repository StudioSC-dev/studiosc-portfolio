import type { ReactNode } from "react";
// The post page's only client component the case-study page lacks. Imported
// here, it ships in this layout's chunk, so the post page's own client
// components match /work/[slug]'s and the two share one chunk of next/link and
// next/image (PRV-45). Turbopack emits a page's small client set as one chunk,
// and two pages share it only when their sets are equal.
import "@/components/gallery/Gallery";

/** The post route's layout: its children, unchanged. */
export default function PostLayout({ children }: { children: ReactNode }) {
  return children;
}
