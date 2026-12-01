"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentProps } from "react";

/**
 * The header's Writing link. It reads the route itself, so the server HTML
 * of every Writing page already carries `aria-current="page"` (on `/blog`
 * and everything under it), with no wait for hydration.
 */
export default function WritingLink(props: ComponentProps<typeof Link>) {
  const pathname = usePathname();
  const href = String(props.href);
  const current = pathname === href || pathname.startsWith(`${href}/`);
  return <Link {...props} aria-current={current ? "page" : undefined} />;
}
