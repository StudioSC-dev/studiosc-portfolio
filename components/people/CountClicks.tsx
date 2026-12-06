"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { count } from "@/lib/beacon";

/**
 * Counts Download CV and Email clicks. The links stay plain anchors with their
 * real `href`; this only listens, and sends the beacon without waiting on it.
 *
 * On the home, the panels' links carry `data-count` and are counted only
 * while the new home is served at `/`. On a person's page the links are
 * recognised by what they point at, inside `main`.
 */
export function CountClicks({
  page,
}: {
  page?: { id: string; email: string; cv: string };
}) {
  const pathname = usePathname();
  useEffect(() => {
    if (!page && pathname !== "/") return;
    const onClick = (event: MouseEvent) => {
      // A middle click opens a new tab; any other auxiliary button does not.
      if (event.type === "auxclick" && event.button !== 1) return;
      const link = (event.target as Element | null)?.closest?.("a");
      if (!link) return;
      let name = link.dataset.count;
      if (!name && page && link.closest("main")) {
        const href = link.getAttribute("href");
        if (href === `mailto:${page.email}`) name = `email-${page.id}-page`;
        else if (
          href === page.cv &&
          /^Download CV/.test(link.textContent ?? "")
        )
          name = `cv-${page.id}-page`;
      }
      if (name) count(name);
    };
    document.addEventListener("click", onClick);
    document.addEventListener("auxclick", onClick);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("auxclick", onClick);
    };
  }, [page, pathname]);
  return null;
}
