import { headingId } from "./writing";

/** One H2 of a post: its anchor id and its text. */
export interface PostHeading {
  id: string;
  text: string;
}

/** The part of a hast node this plugin reads. */
interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function textOf(node: HastNode): string {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(textOf).join("");
}

/**
 * A rehype plugin that gives every H2 an anchor id and notes it in `into`, in
 * document order, so the "On this page" rail and the headings agree. Equal
 * headings get -2, -3 and so on.
 */
export function rehypeHeadingIds(into: PostHeading[]) {
  return () => (tree: HastNode) => {
    const used = new Set<string>();
    const visit = (node: HastNode) => {
      if (node.type === "element" && node.tagName === "h2") {
        const text = textOf(node).trim();
        const base = headingId(text) || "section";
        let id = base;
        for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
        used.add(id);
        node.properties = { ...node.properties, id };
        into.push({ id, text });
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}
