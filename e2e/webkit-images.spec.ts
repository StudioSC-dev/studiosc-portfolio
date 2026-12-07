import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, type Response } from "@playwright/test";
import { CLOUDINARY, test, withoutJxl } from "./support/test";
import { stubVercelInsights } from "./support/page";

// PRV-42: the suite's WebKit asks Cloudinary for its other formats, since the
// WebKit build CI runs decodes JPEG XL slowly enough to stall a page.

const ROOT = path.join(__dirname, "..");

type Seen = { url: string; accept: string; type: string };

/** Every image response `route` loads, scrolled through so lazy images load too. */
async function imagesOn(page: Page, route: string): Promise<Seen[]> {
  const pending: Promise<Seen>[] = [];
  const onResponse = (response: Response) => {
    const request = response.request();
    if (request.resourceType() !== "image") return;
    pending.push(
      request.allHeaders().then((headers) => ({
        url: request.url(),
        accept: headers.accept ?? "",
        type: response.headers()["content-type"] ?? "",
      }))
    );
  };
  page.on("response", onResponse);
  await page.goto(route);
  await page.waitForLoadState("networkidle");
  for (const image of await page.locator("img").all()) {
    await image.scrollIntoViewIfNeeded();
  }
  await page.waitForLoadState("networkidle");
  page.off("response", onResponse);
  return Promise.all(pending);
}

test.describe("PRV-42", () => {
  test("webkit asks cloudinary for webp", async ({ page, browserName }) => {
    await stubVercelInsights(page);
    // The work page draws its project cards from Cloudinary through `f_auto`;
    // the about page draws the people's photos from the site itself.
    const seen = [
      ...(await imagesOn(page, "/work")),
      ...(await imagesOn(page, "/about")),
    ];
    const cloud = seen.filter((s) => CLOUDINARY.test(s.url));
    const own = seen.filter((s) => !CLOUDINARY.test(s.url));
    expect(
      cloud.filter((s) => s.url.includes("/f_auto,")).length,
      "Cloudinary f_auto images"
    ).toBeGreaterThan(0);
    expect(own.length, "the site's own images").toBeGreaterThan(0);

    // The browser's own image Accept, as every non-Cloudinary image sends it.
    const accepts = [...new Set(own.map((s) => s.accept))];
    expect(accepts, "one Accept for the site's own images").toHaveLength(1);
    const [native] = accepts;

    for (const image of cloud) {
      if (browserName === "webkit") {
        // WebKit lists JPEG XL; its Cloudinary requests drop just that entry.
        expect(native).toContain("image/jxl");
        expect(image.accept, image.url).toBe(withoutJxl(native));
        expect(image.accept, image.url).not.toContain("image/jxl");
        expect(image.type, image.url).not.toBe("image/jxl");
      } else {
        expect(image.accept, image.url).toBe(native);
      }
    }
  });

  test("every spec uses the suite's test", async ({ browserName }) => {
    test.skip(browserName !== "chromium", "reads files only");
    const specs = readdirSync(path.join(ROOT, "e2e")).filter((f) =>
      f.endsWith(".spec.ts")
    );
    expect(specs.length).toBeGreaterThan(0);
    for (const spec of specs) {
      const source = readFileSync(path.join(ROOT, "e2e", spec), "utf8");
      expect(source, spec).toMatch(
        /^import \{[^}]*\btest\b[^}]*\} from "\.\/support\/test";$/m
      );
      for (const m of source.matchAll(
        /^import \{([^}]*)\} from "@playwright\/test";$/gm
      )) {
        const names = m[1].split(",").map((n) => n.trim());
        expect(names, `${spec} takes test from @playwright/test`).not.toContain(
          "test"
        );
      }
    }
  });
});
