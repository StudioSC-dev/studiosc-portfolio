import type { ComponentType } from "react";
import { RANGE_CATEGORIES } from "@/content/range";
import { LabDemoMount, type LabDemoId } from "../LabDemoMount";
import type { Fragment } from "./types";

/**
 * A lab plate's fragment. Its figure holds only the client boundary; the
 * demo behind it is a separate chunk that loads when the plate is first
 * picked (components/range/LabDemoMount.tsx).
 */
export function labFragment(
  demo: LabDemoId,
  parts: Pick<Fragment, "Peek" | "caption" | "phoneCaption">,
  /** The demo's copy, passed to it on mount (LabDemoProps). */
  text: readonly string[] = [],
  /** Static markup the demo draws as is, rendered here on the server. */
  Chrome?: ComponentType
): Fragment {
  const chrome = Chrome ? <Chrome /> : null;
  const index = RANGE_CATEGORIES.findIndex(
    (category) => category.plate.fragmentId === demo
  );
  return {
    ...parts,
    Desktop: () => (
      <LabDemoMount
        demo={demo}
        index={index}
        variant="desktop"
        text={text}
        chrome={chrome}
      />
    ),
    Phone: () => (
      <LabDemoMount
        demo={demo}
        index={index}
        variant="phone"
        text={text}
        chrome={chrome}
      />
    ),
  };
}
