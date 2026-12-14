import path from "node:path";
import { expect, type Browser, type Page } from "@playwright/test";
import { test } from "./support/test";
import { THEME_STORAGE_KEY, type Theme } from "../lib/theme";
import { readJson } from "../scripts/boards/model";
import { ROOT } from "./support/git";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import matter from "gray-matter";
import { cleanEnv, git, gitBuffer, prRange } from "./support/git";

const header = (page: Page) =>
  page.locator('[data-board-section="chrome/header"]');
const footer = (page: Page) =>
  page.locator('[data-board-section="chrome/footer"]');

/**
 * Writing keeps href="/blog"; once PRV-14 merges, /blog redirects to the work
 * stream, whose heading is "How we build".
 */
const writingMoved = readJson<string[]>(
  path.join(ROOT, "docs/boards/merged.json")
).includes("PRV-14");
const WRITING = writingMoved
  ? { url: /\/blog\/work$/, heading: "How we build" }
  : { url: /\/blog$/, heading: "Blog" };

/**
 * Opens the 404 with `theme` chosen explicitly (stored), under the opposite
 * system setting, and reads what is painted: the heading in main, the surface
 * behind it, and the chrome.
 */
async function notFoundIn(browser: Browser, baseURL: string, theme: Theme) {
  const context = await browser.newContext({
    baseURL,
    colorScheme: theme === "dark" ? "light" : "dark",
  });
  const page = await context.newPage();
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
    THEME_STORAGE_KEY,
    theme,
  ] as const);
  const response = await page.goto("/no-such-page");
  expect(response?.status()).toBe(404);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  const heading = page
    .getByRole("main")
    .getByRole("heading", { level: 1, name: "Holly ate this page" });
  await expect(heading).toBeVisible();
  await expect(header(page)).toBeVisible();
  await expect(footer(page)).toBeVisible();
  const painted = await page.evaluate(() => {
    const token = (name: string) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      document.body.appendChild(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    };
    // The colour actually behind an element: its first painted ancestor.
    const surface = (el: Element | null) => {
      for (let at = el; at; at = at.parentElement) {
        const bg = getComputedStyle(at).backgroundColor;
        if (bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") return bg;
      }
      return "none";
    };
    const h1 = document.querySelector("main h1")!;
    const box = h1.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2
    );
    const chrome = ["chrome/header", "chrome/footer"].map((id) => {
      const el = document.querySelector(`[data-board-section="${id}"]`)!;
      const text = el.querySelector("a, p")!;
      return {
        id,
        surface: surface(el),
        colour: getComputedStyle(text).color,
      };
    });
    return {
      gallery: token("--gallery"),
      ink: token("--ink"),
      headingOnTop: hit !== null && (hit === h1 || h1.contains(hit)),
      headingSurface: surface(h1),
      headingColour: getComputedStyle(h1).color,
      chrome,
    };
  });
  await context.close();
  return painted;
}

test.describe("Navigation", () => {
  test.describe("desktop nav links", () => {
    test.use({ viewport: { width: 1280, height: 720 } });

    test("should navigate to all main pages", async ({ page }, testInfo) => {
      test.skip(testInfo.project.name.startsWith("Mobile"), "desktop nav");
      await page.goto("/");
      const nav = header(page).getByRole("navigation", { name: "Main" });

      await nav.getByRole("link", { name: "Work", exact: true }).click();
      await expect(page).toHaveURL(/\/work$/);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

      const writing = nav.getByRole("link", { name: "Writing", exact: true });
      await expect(writing).toHaveAttribute("href", "/blog");
      await writing.click();
      await expect(page).toHaveURL(WRITING.url);
      await expect(
        page.getByRole("heading", { level: 1, name: WRITING.heading })
      ).toBeVisible();

      // About sits in the footer; its heading is the board's.
      await footer(page)
        .getByRole("link", { name: "About", exact: true })
        .click();
      await expect(page).toHaveURL(/\/about$/);
      const about = page.getByRole("heading", { level: 1 });
      await expect(about).toHaveText("Seth builds. Christine tests.");

      await nav.getByRole("link", { name: "Start a project" }).click();
      await expect(page).toHaveURL(/\/contact$/);

      await header(page).getByRole("link", { name: "StudioSC, home" }).click();
      await expect(page).toHaveURL("/");
    });
  });

  test("should have mobile menu on small screens", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/");

    const menuButton = header(page).getByRole("button", { name: "Menu" });
    await expect(menuButton).toBeVisible();

    await menuButton.click();
    await expect(
      page
        .locator("#phone-menu")
        .getByRole("link", { name: "Work", exact: true })
    ).toBeVisible();
  });

  test("themed generic 404", async ({ page, browser }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL!;
    const galleries: string[] = [];
    for (const theme of ["light", "dark"] as const) {
      const painted = await notFoundIn(browser, baseURL, theme);
      galleries.push(painted.gallery);
      // Nothing covers the message, and it sits on the theme's own surface.
      expect(painted.headingOnTop, theme).toBe(true);
      expect(painted.headingSurface, theme).toBe(painted.gallery);
      expect(painted.headingColour, theme).toBe(painted.ink);
      for (const part of painted.chrome) {
        expect(part.surface, `${theme} ${part.id}`).toBe(painted.gallery);
        expect(part.colour, `${theme} ${part.id}`).toBe(painted.ink);
      }
    }
    // The two themes really differ.
    expect(galleries[0]).not.toBe(galleries[1]);

    // The shared home link leads back to /.
    const response = await page.goto("/no-such-page");
    expect(response?.status()).toBe(404);
    await header(page).getByRole("link", { name: "StudioSC, home" }).click();
    await expect(page).toHaveURL("/");
  });
});

// ---------------------------------------------------------------------------
// STU-877: odd and dot-prefixed /blog paths give the 404 page, never a 500.

const CLEAN_TITLE = "an odd blog path gives the 404 page on a clean build";
const LOCK_TITLE =
  "an odd blog path gives the 404 page with a stale photo lock planted";
const ODD_SLUG = "/blog/no-such-post.v1";
const LOCK_URL = "/blog/.name.photos-lock";
const ROUTE_URL = "/blog/.route-check";
const POST_URL = "/blog/welcome";
const ASSET_URL = "/blog/welcome/cover-400.webp";

/** A free local port, so these builds never meet the suite's own server. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Builds a throwaway copy of a commit's tree (BLOG404_TREE, default HEAD) with
 * `planted` empty files in its public/blog, serves it with `next start`, runs
 * `check` against it, then stops the server and deletes the copy, pass or
 * fail. The checkout's own .next and public/ are never touched.
 */
async function withBlogBuild(
  planted: string[],
  check: (origin: string, tree: string, copy: string) => Promise<void>
) {
  const tree = git([
    "rev-parse",
    "--verify",
    `${process.env.BLOG404_TREE?.trim() || "HEAD"}^{commit}`,
  ]).trim();
  const copy = mkdtempSync(path.join(tmpdir(), "blog404-"));
  let server: ChildProcess | undefined;
  try {
    const archive = gitBuffer(["archive", tree]);
    execFileSync("tar", ["-x", "-C", copy], { input: archive });
    // Turbopack rejects a symlinked node_modules, so link a copy instead.
    const modules = [
      path.join(ROOT, "node_modules"),
      path.join(copy, "node_modules"),
    ];
    try {
      execFileSync("cp", ["-al", ...modules]);
    } catch {
      execFileSync("cp", ["-a", ...modules]);
    }
    for (const file of planted) {
      const target = path.join(copy, "public", file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, "");
    }
    const env = cleanEnv({ NODE_ENV: "production" });
    execFileSync("npm", ["run", "build"], { cwd: copy, env, stdio: "pipe" });
    const port = await freePort();
    server = spawn(
      process.execPath,
      [
        path.join(ROOT, "node_modules/next/dist/bin/next"),
        "start",
        "-p",
        String(port),
      ],
      { cwd: copy, env, stdio: "ignore" }
    );
    const origin = `http://127.0.0.1:${port}`;
    for (let i = 0; ; i++) {
      try {
        await fetch(origin);
        break;
      } catch {
        if (i > 120) throw new Error("the built copy never answered");
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    await check(origin, tree, copy);
  } finally {
    server?.kill("SIGKILL");
    rmSync(copy, { recursive: true, force: true });
  }
}

/** Status and h1 of a path, read in a real page. */
async function statusAndHeading(page: Page, origin: string, url: string) {
  const response = await page.goto(origin + url);
  const h1 = page.getByRole("main").getByRole("heading", { level: 1 });
  const heading =
    (await h1.count()) > 0 ? ((await h1.first().textContent()) ?? "") : "";
  return {
    status: response?.status() ?? 0,
    holly: heading === "Holly ate this page",
  };
}

const HOLLY_404 = { status: 404, holly: true };

/** Lines a diff of one file removes and adds. */
function diffLines(fork: string, head: string, file: string) {
  const lines = git(["diff", "-U0", fork, head, "--", file]).split("\n");
  const body = lines.filter(
    (l) => !l.startsWith("+++") && !l.startsWith("---")
  );
  return {
    removed: body.filter((l) => l.startsWith("-")),
    added: body.filter((l) => l.startsWith("+")),
  };
}

/** The text of `async name() { ... },` inside next.config.ts at a commit. */
function configMethod(sha: string, name: string): string {
  const text = git(["show", `${sha}:next.config.ts`]);
  const start = text.indexOf(`  async ${name}() {`);
  const end = text.indexOf("\n  },\n", start);
  return start < 0 || end < 0 ? "" : text.slice(start, end);
}

test.describe("Odd blog paths", () => {
  test.describe.configure({ timeout: 900_000 });

  test(CLEAN_TITLE, async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name !== "chromium",
      "judged once, in desktop Chromium: each scenario builds the site"
    );
    await withBlogBuild([], async (origin, tree, copy) => {
      expect(await statusAndHeading(page, origin, ODD_SLUG)).toEqual(HOLLY_404);
      expect(await statusAndHeading(page, origin, LOCK_URL)).toEqual(HOLLY_404);
      // Real pages and assets still answer 200 (they did on 91bb4ac).
      const post = await statusAndHeading(page, origin, POST_URL);
      expect(post.status).toBe(200);
      expect(post.holly).toBe(false);
      const title = matter(
        await readFile(path.join(copy, "content/blog/welcome.mdx"), "utf8")
      ).data.title;
      expect(title).toBe("Welcome to StudioSC");
      await expect(
        page.getByRole("main").getByRole("heading", { level: 1 })
      ).toHaveText(title);
      const asset = await fetch(origin + ASSET_URL);
      expect(asset.status).toBe(200);
      const bytes = Buffer.from(await asset.arrayBuffer());
      expect(
        bytes.equals(gitBuffer(["show", `${tree}:public${ASSET_URL}`]))
      ).toBe(true);
    });

    // The introducing PR changes only the fix and these tests.
    const range = prRange();
    if (!range) return;
    const fork = git(["merge-base", range.base, range.head]).trim();
    const baseSpec = git(["show", `${fork}:e2e/navigation.spec.ts`]);
    if (baseSpec.includes(CLEAN_TITLE)) return; // later PRs: additive
    expect(
      git(["diff", "--name-only", fork, range.head])
        .split("\n")
        .filter(Boolean)
        .sort()
    ).toEqual(["e2e/navigation.spec.ts", "next.config.ts"]);

    const config = diffLines(fork, range.head, "next.config.ts");
    expect(config.removed).toEqual([]);
    const addedConfig = config.added.join("\n");
    expect(addedConfig).toContain("rewrites");
    expect(addedConfig).toContain("beforeFiles");
    for (const name of ["redirects", "headers"]) {
      expect(configMethod(range.head, name), name).toBe(
        configMethod(fork, name)
      );
      expect(configMethod(fork, name), name).not.toBe("");
    }

    const spec = diffLines(fork, range.head, "e2e/navigation.spec.ts");
    expect(spec.removed, "no existing line is removed").toEqual([]);
    const addedSpec = spec.added.join("\n");
    expect(addedSpec).toContain(CLEAN_TITLE);
    expect(addedSpec).toContain(LOCK_TITLE);
    const headSpec = git(["show", `${range.head}:e2e/navigation.spec.ts`]);
    // Everything from the existing describe block to the new section is the
    // base's text, so both existing scenarios are untouched.
    const existing = (text: string) =>
      text
        .slice(
          text.indexOf('test.describe("Navigation"'),
          text.lastIndexOf("\n// ---", text.indexOf("// STU-877"))
        )
        .trimEnd();
    for (const title of [
      "themed generic 404",
      "should navigate to all main pages",
    ])
      expect(existing(headSpec)).toContain(`"${title}"`);
    expect(existing(headSpec)).toBe(
      baseSpec.slice(baseSpec.indexOf('test.describe("Navigation"')).trimEnd()
    );
  });

  test(LOCK_TITLE, async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name !== "chromium",
      "judged once, in desktop Chromium: each scenario builds the site"
    );
    try {
      await withBlogBuild(
        ["blog/.name.photos-lock", "blog/.route-check"],
        async (origin) => {
          const seen = {
            odd: await statusAndHeading(page, origin, ODD_SLUG),
            lock: await statusAndHeading(page, origin, LOCK_URL),
            route: await statusAndHeading(page, origin, ROUTE_URL),
          };
          expect(seen).toEqual({
            odd: HOLLY_404,
            lock: HOLLY_404,
            route: HOLLY_404,
          });
        }
      );
    } finally {
      // The checkout itself never held a fixture; make sure of it.
      for (const name of [".name.photos-lock", ".route-check"]) {
        expect(existsSync(path.join(ROOT, "public/blog", name))).toBe(false);
      }
    }
  });
});
