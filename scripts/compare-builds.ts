/**
 * Compares what visitors get from two production builds (PRV-45):
 *
 *   npx tsx scripts/compare-builds.ts <build-a> <build-b>
 *
 * Each argument is a project directory holding a `.next` build. It checks
 * that both builds prerender the same pages and serve the same routes
 * (`prerender-manifest.json` routes, `app-path-routes-manifest.json`), and
 * that every prerendered `.html` page is the same in both once its
 * `<script>` elements and script preload links (`rel="preload"` with
 * `as="script"`, in any attribute order) are removed: the markup, images,
 * `src`, `srcset` and `sizes` visitors see. Chunk names and the scripts that
 * load them may differ; any other link, a script prefetch included, may not.
 * Prints one line per difference and a summary, and exits 1 when anything
 * differs.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/** A tag's attributes, names lower-cased, in any order. */
function attributes(tag: string): Map<string, string> {
  const found = new Map<string, string>();
  const attr =
    /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const m of tag
    .replace(/^<link\b/i, "")
    .replace(/\/?>$/, "")
    .matchAll(attr))
    found.set(m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? "");
  return found;
}

/** A `<link>` whose `rel` is exactly `preload` and whose `as` is `script`. */
function isScriptPreload(tag: string): boolean {
  const attrs = attributes(tag);
  return (
    attrs.get("rel")?.trim().toLowerCase() === "preload" &&
    attrs.get("as")?.trim().toLowerCase() === "script"
  );
}

/**
 * A page's markup without its `<script>` elements and its script preload
 * links. Every other link stays, a script prefetch (`rel="prefetch"`)
 * included, so a change to one is reported.
 */
export function visibleMarkup(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<link\b[^>]*>/gi, (tag) => (isScriptPreload(tag) ? "" : tag));
}

function htmlFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".html")) out.push(full);
    }
  };
  walk(dir);
  return out.map((f) => path.relative(dir, f)).sort();
}

const readJson = (file: string): unknown =>
  JSON.parse(readFileSync(file, "utf8"));

/** Sorted keys, so two equal manifests print equally. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0
          )
        )
      : v
  );

export function compareBuilds(a: string, b: string): string[] {
  const problems: string[] = [];
  const [nextA, nextB] = [a, b].map((dir) => path.join(dir, ".next"));
  for (const dir of [nextA, nextB])
    if (!existsSync(path.join(dir, "BUILD_ID")))
      return [`${dir}: no production build`];

  const routes = (next: string) =>
    Object.keys(
      (
        readJson(path.join(next, "prerender-manifest.json")) as {
          routes: Record<string, unknown>;
        }
      ).routes
    ).sort();
  if (canonical(routes(nextA)) !== canonical(routes(nextB)))
    problems.push("prerendered routes differ");
  const appRoutes = (next: string) =>
    canonical(readJson(path.join(next, "app-path-routes-manifest.json")));
  if (appRoutes(nextA) !== appRoutes(nextB)) problems.push("app routes differ");

  const [pagesA, pagesB] = [nextA, nextB].map((next) =>
    htmlFiles(path.join(next, "server/app"))
  );
  if (canonical(pagesA) !== canonical(pagesB))
    problems.push("the prerendered pages differ");
  let same = 0;
  for (const page of pagesA.filter((p) => pagesB.includes(p))) {
    const [x, y] = [nextA, nextB].map((next) =>
      visibleMarkup(readFileSync(path.join(next, "server/app", page), "utf8"))
    );
    if (x === y) same++;
    else problems.push(`${page}: markup differs`);
  }
  console.log(
    `${same} of ${pagesA.length} pages equal; ${routes(nextA).length} prerendered routes`
  );
  return problems;
}

if (require.main === module) {
  const [a, b] = process.argv.slice(2);
  if (!a || !b) {
    console.error("usage: tsx scripts/compare-builds.ts <build-a> <build-b>");
    process.exit(2);
  }
  const problems = compareBuilds(a, b);
  for (const problem of problems) console.log(problem);
  console.log(problems.length === 0 ? "builds match" : "builds differ");
  process.exit(problems.length === 0 ? 0 : 1);
}
