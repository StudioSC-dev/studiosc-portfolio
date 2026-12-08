import { z } from "zod";
import { STATUS_KEYS } from "./statuses";

/** True for any form of github.com/studiosc (our account is StudioSC-dev). */
export function pointsAtObsoleteAccount(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "github.com") return false;
  const account = url.pathname.split("/").filter(Boolean)[0] ?? "";
  return account.toLowerCase().replace(/\.git$/, "") === "studiosc";
}

const positiveInteger = z.number().int().positive();

/** A case image: every field is required, the size as a positive integer. */
const projectImageSchema = z.strictObject({
  src: z.string().min(1),
  width: positiveInteger,
  height: positiveInteger,
  alt: z.string().min(1),
});

const projectShotSchema = projectImageSchema.extend({
  caption: z.string().min(1),
});

/**
 * Project frontmatter. Strict, so a leftover key (for example one of the old
 * status booleans) fails instead of being ignored.
 */
export const projectFrontmatterSchema = z.strictObject({
  title: z.string(),
  description: z.string(),
  date: z.string(),
  tags: z.array(z.string()),
  status: z.enum(STATUS_KEYS),
  summary: z.string().min(1).max(80),
  builtWith: z.array(z.string().min(1)).min(1).max(3),
  thumbnail: z.string().optional(),
  runsOn: z.array(z.string().min(1)).min(1).max(3).optional(),
  lead: projectImageSchema.optional(),
  screenshots: z.array(projectShotSchema).max(3).optional(),
  githubUrl: z
    .string()
    .refine((url) => !pointsAtObsoleteAccount(url), {
      message:
        "githubUrl points at github.com/studiosc, which is not our account",
    })
    .optional(),
  liveUrl: z
    .string()
    .refine((url) => !pointsAtObsoleteAccount(url), {
      message:
        "liveUrl points at github.com/studiosc, which is not our account",
    })
    .optional(),
});

export type ProjectFrontmatter = z.infer<typeof projectFrontmatterSchema>;
