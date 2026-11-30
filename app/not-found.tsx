import type { Metadata } from "next";
import { HollyNotFound } from "@/components/holly/HollyNotFound";

export const metadata: Metadata = {
  title: "Page not found",
};

/**
 * The 404, inside the shared header and footer and in the visitor's theme:
 * "Holly ate this page" (pages-404-desktop, pages-404-phone).
 */
export default function NotFound() {
  return <HollyNotFound />;
}
