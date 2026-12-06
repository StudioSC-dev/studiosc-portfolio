"use client";

import { useEffect } from "react";
import { count } from "@/lib/beacon";

/**
 * Counts Download CV and Email clicks on a person's own page. The links stay
 * plain anchors with their real `href`; this only listens, recognises them by
 * what they point at inside `main`, and sends the beacon without waiting on
 * it. (The home panels are counted by RangeSwitch, which knows when the new
 * home is served at `/`.)
 */
export function CountClicks({
  page,
}: {
  page: { id: string; email: string; cv: string };
}) {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      // A middle click opens a new tab; any other auxiliary button does not.
      if (event.type === "auxclick" && event.button !== 1) return;
      const link = (event.target as Element | null)?.closest?.("main a");
      if (!link) return;
      const href = link.getAttribute("href");
      if (href === `mailto:${page.email}`) count(`email-${page.id}-page`);
      else if (href === page.cv && /^Download CV/.test(link.textContent ?? ""))
        count(`cv-${page.id}-page`);
    };
    document.addEventListener("click", onClick);
    document.addEventListener("auxclick", onClick);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("auxclick", onClick);
    };
  }, [page.id, page.email, page.cv]);
  return null;
}
