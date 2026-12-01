import { readdir, readFile } from "fs/promises";
import { join } from "path";
import matter from "gray-matter";
import { parse as parseYaml } from "yaml";
import type { BlogPost, Project } from "@/types";
import { calculateReadingTime } from "./utils";
import {
  pointsAtObsoleteAccount,
  projectFrontmatterSchema,
} from "./projects-schema";
import {
  POST_SLUG,
  RESERVED_POST_SLUGS,
  postFrontmatterSchema,
  type PostCategory,
} from "./posts-schema";
import { RANGE_CATEGORIES, validateRange } from "../content/range";

const blogDirectory = join(process.cwd(), "content/blog");
const projectsDirectory = join(process.cwd(), "content/projects");

/**
 * Drop a leading `# Heading` from an MDX body.
 *
 * Every content file opens with an H1 that repeats its frontmatter `title`,
 * which the page already renders as the real `<h1>`. Left in, each page ships
 * two H1s — a duplicated title on screen and an accessibility problem. Stripping
 * it here keeps the MDX files readable on their own (e.g. on GitHub).
 */
function stripLeadingH1(content: string): string {
  return content.replace(/^\s*#\s+.*(\r?\n)+/, "");
}

/** The projects a post may name: one per file in `content/projects/`. */
async function projectSlugs(directory: string): Promise<Set<string>> {
  const files = await readdir(directory);
  return new Set(
    files.filter((f) => f.endsWith(".mdx")).map((f) => f.replace(/\.mdx$/, ""))
  );
}

function invalidPost(file: string, reason: string): never {
  throw new Error(`Invalid post frontmatter in ${file}: ${reason}`);
}

/**
 * One post, parsed through the schema. A bad file throws an error that names
 * it, so it fails the build instead of quietly dropping out of the lists.
 */
function parsePost(
  file: string,
  fileContents: string,
  projects: ReadonlySet<string>
) {
  const slug = file.replace(/\.mdx$/, "");
  if (!POST_SLUG.test(slug)) {
    invalidPost(file, "the file name must be lowercase words and dashes");
  }
  if (RESERVED_POST_SLUGS.includes(slug)) {
    invalidPost(
      file,
      `the slug "${slug}" is reserved for the /blog/${slug} list`
    );
  }
  if (!hasFrontmatterFences(fileContents)) {
    invalidPost(file, "missing opening or closing --- delimiter");
  }
  let parsedFile: ReturnType<typeof matter>;
  try {
    // An options object skips gray-matter's content cache, whose hits drop
    // the raw `matter` text this loader reads.
    parsedFile = matter(fileContents, {});
  } catch (error) {
    return invalidPost(
      file,
      error instanceof Error ? error.message : String(error)
    );
  }
  const { content } = parsedFile;
  // The front matter is parsed with the YAML 1.2 core schema, which has no
  // timestamp type, so `date: 2026-02-30` stays the text the author wrote
  // (gray-matter's own parser would turn it into a Date and roll it onto
  // another day). The date schema then judges that text.
  let data: unknown;
  try {
    data = parseYaml(parsedFile.matter, { schema: "core" }) ?? {};
  } catch (error) {
    return invalidPost(
      file,
      error instanceof Error ? error.message : String(error)
    );
  }
  const parsed = postFrontmatterSchema.safeParse(data);
  if (!parsed.success) {
    return invalidPost(
      file,
      parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ")
    );
  }
  const frontmatter = parsed.data;
  if (frontmatter.projectSlug && !projects.has(frontmatter.projectSlug)) {
    invalidPost(file, `projectSlug: no project "${frontmatter.projectSlug}"`);
  }
  if (
    frontmatter.cover &&
    !frontmatter.cover.src.startsWith(`/blog/${slug}/`)
  ) {
    invalidPost(file, `cover.src: must be under /blog/${slug}/`);
  }
  const post: BlogPost = {
    slug,
    ...frontmatter,
    readingTime: calculateReadingTime(content),
  };
  return { post, content };
}

/**
 * Read every post, newest first. Malformed frontmatter throws, naming the
 * file, so a bad file fails the build.
 */
export async function getBlogPosts(
  directory: string = blogDirectory,
  projectsDir: string = projectsDirectory
): Promise<BlogPost[]> {
  const [files, projects] = await Promise.all([
    readdir(directory),
    projectSlugs(projectsDir),
  ]);
  const posts = await Promise.all(
    files
      .filter((file) => file.endsWith(".mdx"))
      .map(async (file) => {
        const fileContents = await readFile(join(directory, file), "utf8");
        return parsePost(file, fileContents, projects).post;
      })
  );

  return posts.sort(
    (a, b) => b.date.localeCompare(a.date) || b.slug.localeCompare(a.slug)
  );
}

export async function getBlogPostsByProject(
  projectSlug: string
): Promise<BlogPost[]> {
  const posts = await getBlogPosts();
  return posts.filter((post) => post.projectSlug === projectSlug);
}

/** The posts of one view, newest first. */
export async function getBlogPostsByCategory(
  category: PostCategory
): Promise<BlogPost[]> {
  const posts = await getBlogPosts();
  return posts.filter((post) => post.category === category);
}

/** One post by slug: `null` when there is no such file, a throw when it is malformed. */
export async function getBlogPost(
  slug: string,
  directory: string = blogDirectory,
  projectsDir: string = projectsDirectory
) {
  // A slug that is not lowercase words and dashes can name no post, and never
  // reaches the file system.
  if (!POST_SLUG.test(slug)) return null;
  const file = `${slug}.mdx`;
  let fileContents: string;
  try {
    fileContents = await readFile(join(directory, file), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const { post, content } = parsePost(
    file,
    fileContents,
    await projectSlugs(projectsDir)
  );
  return { ...post, content: stripLeadingH1(content) };
}

/**
 * Both fences must be a line that is exactly `---`. A line that merely starts
 * with `---` (such as `---typo`) closes the block for gray-matter, so it is
 * rejected rather than skipped over.
 */
function hasFrontmatterFences(fileContents: string): boolean {
  const lines = fileContents.replace(/^\uFEFF/, "").split("\n");
  const exact = (line: string) => line.replace(/\r$/, "") === "---";
  if (!exact(lines[0])) return false;
  const closing = lines.findIndex(
    (line, index) => index > 0 && line.startsWith("---")
  );
  return closing > 0 && exact(lines[closing]);
}

function parseProject(file: string, fileContents: string) {
  if (!hasFrontmatterFences(fileContents)) {
    throw new Error(
      `Invalid project frontmatter in ${file}: missing opening or closing --- delimiter`
    );
  }
  let parsedFile: ReturnType<typeof matter>;
  try {
    parsedFile = matter(fileContents);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid project frontmatter in ${file}: ${reason}`);
  }
  const { data, content } = parsedFile;
  const parsed = projectFrontmatterSchema.safeParse(data);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid project frontmatter in ${file}: ${issues}`);
  }
  // A link in the body to the obsolete account would ship as written.
  const stale = (content.match(/https?:\/\/[^\s)<>"'\]]+/gi) ?? []).filter(
    pointsAtObsoleteAccount
  );
  if (stale.length > 0) {
    throw new Error(
      `Invalid project content in ${file}: links to github.com/studiosc, which is not our account (${stale.join(", ")})`
    );
  }
  return {
    project: {
      slug: file.replace(/\.mdx$/, ""),
      ...parsed.data,
    } satisfies Project,
    content,
  };
}

/**
 * Read every project. Malformed frontmatter throws, naming the file, so a bad
 * file fails the build instead of quietly disappearing from the site.
 */
export async function getProjects(
  directory: string = projectsDirectory
): Promise<Project[]> {
  const files = await readdir(directory);
  const mdxFiles = files.filter((file) => file.endsWith(".mdx"));

  const projects = await Promise.all(
    mdxFiles.map(async (file) => {
      const fileContents = await readFile(join(directory, file), "utf8");
      return parseProject(file, fileContents).project;
    })
  );

  return projects.sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );
}

/** One project by slug: `null` when there is no such file, a throw when it is malformed. */
export async function getProject(
  slug: string,
  directory: string = projectsDirectory
) {
  const file = `${slug}.mdx`;
  let fileContents: string;
  try {
    fileContents = await readFile(join(directory, file), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
  const { project, content } = parseProject(file, fileContents);
  return { ...project, content: stripLeadingH1(content) };
}

/** Build-time check of the shipped Range against the project files. */
export async function validateShippedRange(): Promise<void> {
  const projects = await getProjects();
  validateRange(
    RANGE_CATEGORIES,
    Object.fromEntries(
      projects.map((project) => [project.slug, project.status])
    )
  );
}
