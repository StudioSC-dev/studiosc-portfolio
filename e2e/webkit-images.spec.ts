import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, type Page, type Response } from "@playwright/test";
import { CLOUDINARY, test } from "./support/test";
import { stubVercelInsights } from "./support/page";

// PRV-42: the suite's WebKit asks Cloudinary for its other formats, since the
// WebKit build CI runs decodes JPEG XL slowly enough to stall a page.

const ROOT = path.join(__dirname, "..");
const E2E = path.join(ROOT, "e2e");
const SUITE_TEST = path.join(E2E, "support", "test.ts");

/** The `src` of the first image on `route` that matches `pick`. */
async function imageSrc(
  page: Page,
  route: string,
  pick: (src: string) => boolean
): Promise<string> {
  await page.goto(route);
  const srcs = await page
    .locator("img[src]")
    .evaluateAll((imgs) => imgs.map((img) => (img as HTMLImageElement).src));
  const src = srcs.find(pick);
  expect(src, `an image on ${route}`).toBeDefined();
  return src!;
}

/** Loads `urls` as images of the current document and waits for each response. */
async function load(page: Page, urls: string[]): Promise<Response[]> {
  const responses = Promise.all(
    urls.map((url) => page.waitForResponse((r) => r.url() === url))
  );
  await page.evaluate((list) => {
    for (const url of list) {
      const img = document.createElement("img");
      img.loading = "eager";
      img.src = url;
      document.body.append(img);
    }
  }, urls);
  return responses;
}

const entries = (accept: string) => accept.split(",").map((e) => e.trim());
const mime = (contentType: string) =>
  contentType.split(";")[0].trim().toLowerCase();

test.describe("PRV-42", () => {
  test("webkit asks cloudinary for webp", async ({ page, browserName }) => {
    await stubVercelInsights(page);
    // Every Cloudinary response the test sees, the pages' own included.
    const fromCloudinary: Response[] = [];
    page.on("response", (r) => {
      if (CLOUDINARY.test(r.url())) fromCloudinary.push(r);
    });
    // A Cloudinary image as the site's loader asks for it (`f_auto`), and one
    // of the site's own images; a fresh query makes each a new request.
    const stamp = `prv42=${Date.now()}`;
    const cloud = await imageSrc(
      page,
      "/work",
      (src) => CLOUDINARY.test(src) && src.includes("/f_auto,")
    );
    const own = await imageSrc(page, "/about", (src) =>
      src.startsWith(new URL(page.url()).origin + "/")
    );
    const [cloudUrl, ownUrl] = [`${cloud}?${stamp}`, `${own}?${stamp}`];

    // Both from the same document.
    const [cloudResponse, ownResponse] = await load(page, [cloudUrl, ownUrl]);
    for (const response of [cloudResponse, ownResponse]) {
      expect(response.status(), response.url()).toBeGreaterThanOrEqual(200);
      expect(response.status(), response.url()).toBeLessThan(300);
      expect(
        mime(response.headers()["content-type"] ?? ""),
        response.url()
      ).toMatch(/^image\//);
    }
    const cloudAccept = (await cloudResponse.request().allHeaders()).accept;
    const ownAccept = (await ownResponse.request().allHeaders()).accept;

    if (browserName === "webkit") {
      // WebKit lists JPEG XL; the site's own image keeps it.
      expect(entries(ownAccept)).toContain("image/jxl");
      // The Cloudinary request drops exactly that entry, the rest in order.
      expect(entries(cloudAccept)).not.toContain("image/jxl");
      expect(cloudAccept).not.toMatch(/jxl/i);
      expect(entries(cloudAccept)).toEqual(
        entries(ownAccept).filter((e) => e !== "image/jxl")
      );
      expect(fromCloudinary).toContain(cloudResponse);
      for (const response of fromCloudinary) {
        expect(response.status(), response.url()).toBeGreaterThanOrEqual(200);
        expect(response.status(), response.url()).toBeLessThan(300);
        const type = mime(response.headers()["content-type"] ?? "");
        expect(type, response.url()).toMatch(/^image\//);
        expect(type, response.url()).not.toBe("image/jxl");
      }
    } else {
      expect(cloudAccept).toBe(ownAccept);
    }
  });

  test("every spec uses the suite's test", async ({ browserName }) => {
    test.skip(browserName !== "chromium", "reads files only");
    // Playwright's default testMatch, since the config sets none.
    const config = readFileSync(
      path.join(ROOT, "playwright.config.ts"),
      "utf8"
    );
    expect(config).not.toMatch(/\btest(Match|Ignore)\b/);
    const specs = testFiles(E2E);
    expect(specs).toContain(path.join(E2E, "chrome.spec.ts"));
    for (const spec of specs) {
      expect(
        fixtureProblems(spec, readFileSync(spec, "utf8")),
        path.relative(ROOT, spec)
      ).toEqual([]);
    }
  });
});

/** Every file under `dir` that Playwright's default testMatch picks up. */
function testFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return testFiles(full);
    return /\.(spec|test)\.[cm]?[jt]sx?$/.test(name) ? [full] : [];
  });
}

/**
 * What stops `file` registering its tests through the suite's `test`: a value
 * import of `test` from `@playwright/test` under any name, or of its default
 * or namespace, and no `test` from `e2e/support/test.ts`.
 */
function fixtureProblems(file: string, source: string): string[] {
  const problems: string[] = [];
  let suite = false;
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  for (const statement of parsed.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    const from = (statement.moduleSpecifier as ts.StringLiteral).text;
    const named = clause.namedBindings;
    const elements =
      named && ts.isNamedImports(named)
        ? named.elements.filter((e) => !e.isTypeOnly)
        : [];
    const imported = (e: ts.ImportSpecifier) => (e.propertyName ?? e.name).text;
    if (from === "@playwright/test") {
      if (clause.name) problems.push("a default import of @playwright/test");
      if (named && ts.isNamespaceImport(named))
        problems.push("a namespace import of @playwright/test");
      for (const e of elements)
        if (imported(e) === "test")
          problems.push(`test from @playwright/test as ${e.name.text}`);
    } else if (
      from.startsWith(".") &&
      path.resolve(path.dirname(file), from) + ".ts" === SUITE_TEST &&
      elements.some((e) => imported(e) === "test" && e.name.text === "test")
    ) {
      suite = true;
    }
  }
  if (!suite) problems.push("no test from e2e/support/test.ts");
  return problems;
}
