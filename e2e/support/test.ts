import { test as base, type BrowserContext } from "@playwright/test";

/** The studio's image host; the site's `next/image` loader serves every remote image from it. */
export const CLOUDINARY = /^https:\/\/res\.cloudinary\.com\//;

/** An Accept header without `image/jxl`, every other entry kept in its order. */
export function withoutJxl(accept: string): string {
  return accept
    .split(",")
    .filter((entry) => entry.split(";")[0].trim().toLowerCase() !== "image/jxl")
    .join(",");
}

const routed = new WeakSet<BrowserContext>();

/**
 * Cloudinary's `f_auto` serves JPEG XL to an Accept that lists it. The WebKit
 * build Playwright runs on CI bundles libjxl 0.8.2, which decodes a large
 * screenshot in seconds on the page's thread and stalls it (PRV-42), so the
 * suite's WebKit asks for the other formats instead. Only Cloudinary image
 * requests change, and only their Accept. Once per context.
 *
 * Any route turns WebKit's resource cache off for the context's pages
 * (Playwright does this for every routed page). Most WebKit tests already
 * route (`stubVercelInsights`); for the rest, a full run of the WebKit
 * projects with and without this route gave the same outcome for every test
 * (PRV-42, Known gaps).
 */
async function askCloudinaryForWebp(context: BrowserContext): Promise<void> {
  if (routed.has(context)) return;
  routed.add(context);
  await context.route(CLOUDINARY, (route) => {
    const request = route.request();
    if (request.resourceType() !== "image") return route.fallback();
    const headers = request.headers();
    return route.fallback({
      headers: { ...headers, accept: withoutJxl(headers.accept ?? "") },
    });
  });
}

/**
 * The suite's `test`: Playwright's, with every context a WebKit project opens
 * routed through `askCloudinaryForWebp`: a spec's own `browser.newContext()`
 * or `browser.newPage()`, and the `context` and `page` fixtures, including
 * Playwright's optional context reuse (`PW_TEST_REUSE_CONTEXT`), which does
 * not go through `browser.newContext()`.
 */
export const test = base.extend({
  browser: [
    async ({ browser, browserName }, use) => {
      if (browserName === "webkit") {
        const newContext = browser.newContext.bind(browser);
        browser.newContext = async (options) => {
          const context = await newContext(options);
          await askCloudinaryForWebp(context);
          return context;
        };
      }
      await use(browser);
    },
    { scope: "worker" },
  ],
  context: async ({ context, browserName }, provide) => {
    if (browserName === "webkit") await askCloudinaryForWebp(context);
    await provide(context);
  },
});
