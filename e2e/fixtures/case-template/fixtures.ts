import matter from "gray-matter";

/**
 * PRV-12 fixtures: case files with good and bad screenshot data. Frontmatter
 * is built from one valid base, so each bad fixture differs from it by one
 * thing.
 */

const CLOUD = "https://res.cloudinary.com/dg0t8ipwi/image/upload/v1/zz-fixture";

export const image = (n: number) => ({
  src: `${CLOUD}-${n}.png`,
  width: 1200,
  height: 800,
  alt: `Fixture image ${n}`,
});

export const shot = (n: number) => ({
  ...image(n),
  caption: `Fixture caption ${n}`,
});

export const BASE_FRONT: Record<string, unknown> = {
  title: "Fixture Case",
  description: "A fixture case study.",
  date: "2026-03-01",
  tags: ["Fixture"],
  status: "live",
  summary: "A fixture case",
  builtWith: ["React"],
};

export const BASE_BODY = `# Fixture Case

An opening line.

## Project Overview

Why the fixture exists.

## The Build (Seth)

- Built the fixture

## Features

- **First**: the first feature
`;

/** A case file: the base frontmatter with `front` laid over it (undefined removes a key). */
export function caseFile(
  front: Record<string, unknown> = {},
  body: string = BASE_BODY
): string {
  const data = { ...BASE_FRONT, ...front };
  for (const key of Object.keys(data)) {
    if (data[key] === undefined) delete data[key];
  }
  return matter.stringify(body, data);
}

const without = <T extends object>(value: T, key: string): T => {
  const copy = { ...value } as Record<string, unknown>;
  delete copy[key];
  return copy as T;
};

export type BadCategory =
  | "lead field"
  | "gallery field"
  | "size"
  | "gallery length"
  | "runsOn length";

export interface BadFixture {
  name: string;
  category: BadCategory;
  front: Record<string, unknown>;
}

const LEAD_FIELDS = ["src", "width", "height", "alt"] as const;
const SHOT_FIELDS = ["src", "width", "height", "alt", "caption"] as const;

/** Each differs from a valid file by one thing; every one must fail the build. */
export const BAD_FIXTURES: BadFixture[] = [
  ...LEAD_FIELDS.map(
    (field): BadFixture => ({
      name: `lead-missing-${field}`,
      category: "lead field",
      front: { lead: without(image(1), field) },
    })
  ),
  ...SHOT_FIELDS.map(
    (field): BadFixture => ({
      name: `shot-missing-${field}`,
      category: "gallery field",
      front: { screenshots: [shot(2), without(shot(3), field)] },
    })
  ),
  ...(["width", "height"] as const).flatMap((dimension) =>
    [0, -5, 12.5, "800", null].map(
      (value, i): BadFixture => ({
        name: `lead-${dimension}-bad-${i}`,
        category: "size",
        front: { lead: { ...image(1), [dimension]: value } },
      })
    )
  ),
  ...(["width", "height"] as const).map(
    (dimension): BadFixture => ({
      name: `shot-${dimension}-zero`,
      category: "size",
      front: { screenshots: [{ ...shot(2), [dimension]: 0 }] },
    })
  ),
  {
    name: "four-screenshots",
    category: "gallery length",
    front: { screenshots: [shot(1), shot(2), shot(3), shot(4)] },
  },
  {
    name: "runson-empty",
    category: "runsOn length",
    front: { runsOn: [] },
  },
  {
    name: "runson-four",
    category: "runsOn length",
    front: { runsOn: ["A", "B", "C", "D"] },
  },
];

export const BAD_CATEGORIES: BadCategory[] = [
  "lead field",
  "gallery field",
  "size",
  "gallery length",
  "runsOn length",
];
