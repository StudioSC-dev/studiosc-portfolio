"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import FilterGroup from "@/components/ui/FilterGroup";
import { PROJECT_FILTERS, type ProjectFilter } from "./writing";

export interface WorkRow {
  slug: string;
  title: string;
  description: string;
  /** Printed, for example "19 Nov 2026". */
  date: string;
  /** The filter the post falls under: its project slug, or "workflow". */
  filter: string;
  project?: { href: string; name: string };
}

const LINK = "underline decoration-1 underline-offset-[0.2em] hover:text-muted";
const PARAM = "project";
const CHANGED = "writing-filter";

const isFilter = (value: string | null): value is ProjectFilter =>
  PROJECT_FILTERS.some((option) => option.value === value);

/** The filter named by `?project=`; "all" for none, an unknown value or the server. */
function readFilter(): ProjectFilter {
  if (typeof window === "undefined") return "all";
  const value = new URLSearchParams(window.location.search).get(PARAM);
  return isFilter(value) ? value : "all";
}

function subscribe(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(CHANGED, onChange);
  };
}

/** Pressing a filter rewrites `?project=` in place, so the view can be linked. */
function pick(value: ProjectFilter) {
  const url = new URL(window.location.href);
  if (value === "all") url.searchParams.delete(PARAM);
  else url.searchParams.set(PARAM, value);
  window.history.replaceState(window.history.state, "", url);
  window.dispatchEvent(new Event(CHANGED));
}

/**
 * "How we build": the project filter, its count and the ruled rows. Without
 * JavaScript, and on the server, every row shows; the filter takes over once
 * the page has hydrated.
 */
export default function WorkList({ rows }: { rows: WorkRow[] }) {
  // The server snapshot reads the URL too: `FilterFromUrl` has already
  // narrowed the page before hydration, so the first client render matches it.
  const selected = useSyncExternalStore<ProjectFilter>(
    subscribe,
    readFilter,
    readFilter
  );
  const shown =
    selected === "all" ? rows : rows.filter((row) => row.filter === selected);
  const count =
    selected === "all"
      ? `${rows.length} posts`
      : `${shown.length} of ${rows.length} posts`;

  return (
    <>
      <div className="mt-6 md:mt-10 md:flex md:items-center md:justify-between md:gap-8">
        <FilterGroup
          label="Filter by project"
          options={PROJECT_FILTERS}
          selected={selected}
          onSelect={pick}
        />
        <p
          aria-live="polite"
          className="m-0 mt-3 text-[0.875rem] leading-5 text-muted md:mt-0 md:text-small md:leading-6"
        >
          {count}
        </p>
      </div>
      <ol className="m-0 mt-5 list-none border-b border-rule p-0 md:mt-6">
        {shown.map((row) => (
          <li
            key={row.slug}
            className="border-t border-rule py-[1.125rem] md:grid md:grid-cols-[8rem_minmax(0,7fr)_minmax(0,2fr)] md:gap-8 md:py-6"
          >
            <p className="m-0 text-[0.875rem] leading-5 text-muted tabular-nums md:mt-1 md:text-small md:leading-6">
              {row.date}
            </p>
            <div>
              <h2 className="m-0 mt-1 text-[1.1875rem] leading-[1.625rem] font-semibold md:mt-0 md:text-[1.5rem] md:leading-8 md:tracking-[-0.01em]">
                <Link
                  href={`/blog/${row.slug}`}
                  className="no-underline hover:text-muted"
                >
                  {row.title}
                </Link>
              </h2>
              <p className="m-0 mt-1.5 line-clamp-3 max-w-[46rem] text-[0.9375rem] leading-[1.375rem] text-muted md:line-clamp-none md:text-copy md:leading-[1.625rem]">
                {row.description}
              </p>
            </div>
            <p
              className={`m-0 mt-1.5 text-[0.875rem] leading-5 font-semibold md:mt-1 md:text-right md:text-small md:leading-6 ${
                row.project ? "" : "max-md:hidden"
              }`}
            >
              {row.project && (
                <Link href={row.project.href} className={LINK}>
                  {row.project.name}
                </Link>
              )}
            </p>
          </li>
        ))}
      </ol>
    </>
  );
}
