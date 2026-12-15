import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { test } from "./support/test";
import ts from "typescript";
import * as links from "../lib/links";
import { THEME_STORAGE_KEY } from "../lib/theme";
import { getProjects } from "../lib/mdx";
import { STATUS_KEYS, STATUSES } from "../lib/statuses";
import { checkSite } from "../scripts/boards/check";
import { describe as describeFailure } from "../scripts/boards/compare";
import {
  isAccepted,
  loadBoards,
  readJson,
  readSpec,
  type RowMeasure,
  type Sections,
} from "../scripts/boards/model";
import { TSX } from "./support/config";
import { BUDGET_ROUTES } from "./support/perf";
import { collectErrors, stubVercelInsights } from "./support/page";
import { existsAt, git, prRange, type PrRange, ROOT } from "./support/git";

/**
 * PRV-4: the shared header and footer, the theme switch, and the shared
 * primitives (CtaLink, PageHeader, StatusText, FilterGroup).
 */

const DESKTOP = { width: 1440, height: 900 };

const chromiumOnly = (name: string) =>
  test.skip(name !== "chromium", "one browser is enough for this check");

async function open(page: Page, route: string) {
  await stubVercelInsights(page);
  const response = await page.goto(route);
  await page.waitForLoadState("networkidle");
  return response;
}

/** The token values for both themes, read off :root. */
async function themeTokens(page: Page, name: string) {
  return page.evaluate((token) => {
    const root = document.documentElement;
    const was = root.getAttribute("data-theme");
    const read = (theme: string) => {
      root.setAttribute("data-theme", theme);
      return getComputedStyle(root).getPropertyValue(token).trim();
    };
    const out = { light: read("light"), dark: read("dark") };
    if (was) root.setAttribute("data-theme", was);
    return out;
  }, name);
}

const theme = (page: Page) =>
  page.evaluate(() => document.documentElement.getAttribute("data-theme"));

const toggle = (page: Page) =>
  page.getByRole("button", { name: /^Switch to the (dark|light) theme$/ });

/** Stores a theme choice before any page script runs. */
const storeChoice = (page: Page, choice: string) =>
  page.addInitScript(
    ([key, value]) => localStorage.setItem(key, value),
    [THEME_STORAGE_KEY, choice]
  );

/** Every read of localStorage throws, as when site data is blocked. */
const blockStorage = (page: Page) =>
  page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("storage is blocked", "SecurityError");
      },
    });
  });

interface FirstFrame {
  theme: string | null;
  gallery: string;
}

/** Records the theme and --gallery on the page's first animation frame. */
const recordFirstFrame = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { __firstFrame: Promise<FirstFrame> };
    w.__firstFrame = new Promise((resolve) =>
      requestAnimationFrame(() => {
        const root = document.documentElement;
        resolve({
          theme: root.getAttribute("data-theme"),
          gallery: getComputedStyle(root).getPropertyValue("--gallery").trim(),
        });
      })
    );
  });

const firstFrame = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __firstFrame: Promise<FirstFrame> }).__firstFrame
  );

/** Holds back every Next.js script, so nothing hydrates. */
const holdHydration = (page: Page) =>
  page.route(/\/_next\/static\/.*\.js(\?|$)/, (route) => route.abort());

/**
 * Where a nav link lands: Writing keeps href="/blog", and once PRV-14 merges
 * /blog redirects to the work stream at /blog/work.
 */
const landsOn = (href: string) =>
  href === "/blog" &&
  readJson<string[]>(path.join(ROOT, "docs/boards/merged.json")).includes(
    "PRV-14"
  )
    ? "/blog/work"
    : href;

const CASE_SLUGS = readdirSync(path.join(ROOT, "content/projects"))
  .filter((f) => f.endsWith(".mdx"))
  .map((f) => f.replace(/\.mdx$/, ""));

/** The computed colour a token resolves to, as `rgb(...)`. */
async function tokenColour(page: Page, token: string) {
  return page.evaluate((t) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${t})`;
    document.body.appendChild(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, token);
}

interface Render {
  /** The component's module, repo-relative. */
  module: string;
  props: Record<string, unknown>;
  children?: string;
}

/**
 * Renders shared components to static markup in a plain Node process. The
 * test runner compiles JSX for its own component testing, so a component
 * imported here would not render as React.
 */
function renderMarkup(renders: Render[]): string[] {
  // Outside the repo, so no lint, type-check or git status ever sees it.
  const dir = mkdtempSync(path.join(tmpdir(), "prv4-render-"));
  const script = path.join(dir, "render.mjs");
  const calls = renders.map((r, i) => {
    const args = [`C${i}`, JSON.stringify(r.props)];
    if (r.children !== undefined) args.push(JSON.stringify(r.children));
    return `renderToStaticMarkup(createElement(${args.join(", ")}))`;
  });
  writeFileSync(
    script,
    [
      'import { createRequire } from "node:module";',
      `const require = createRequire(${JSON.stringify(path.join(ROOT, "package.json"))});`,
      'const { createElement } = require("react");',
      'const { renderToStaticMarkup } = require("react-dom/server");',
      ...renders.map(
        (r, i) =>
          `const C${i} = (await import(${JSON.stringify(path.join(ROOT, r.module))})).default;`
      ),
      `console.log(JSON.stringify([${calls.join(", ")}]));`,
    ].join("\n")
  );
  try {
    const out = execFileSync(
      TSX,
      ["--tsconfig", path.join(ROOT, "tsconfig.json"), script],
      { cwd: ROOT, encoding: "utf8" }
    );
    return JSON.parse(out.trim().split("\n").at(-1)!) as string[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The esbuild that tsx (a dev dependency) runs on, for browser fixtures. */
interface Bundler {
  buildSync(options: Record<string, unknown>): {
    outputFiles: { text: string }[];
  };
}
const esbuild = (() => {
  const fromRepo = createRequire(path.join(ROOT, "package.json"));
  return createRequire(fromRepo.resolve("tsx/package.json"))(
    "esbuild"
  ) as Bundler;
})();

/**
 * A live React fixture for FilterGroup, bundled for the browser: a caller
 * that keeps the selection in state, as PRV-11 and PRV-14 will, and records
 * every value the group reports in `window.__picks`.
 */
function filterFixture(): string {
  const entry = [
    'import { createElement, useState } from "react";',
    'import { createRoot } from "react-dom/client";',
    `import FilterGroup from ${JSON.stringify(path.join(ROOT, "components/ui/FilterGroup.tsx"))};`,
    "const options = [",
    '  { value: "all", label: "All" },',
    '  { value: "live", label: "Live" },',
    '  { value: "in-qa", label: "In QA" },',
    "];",
    "window.__picks = [];",
    "function Caller() {",
    '  const [selected, setSelected] = useState("all");',
    "  return createElement(FilterGroup, {",
    '    label: "Filter by status",',
    "    options,",
    "    selected,",
    "    onSelect: (value) => {",
    "      window.__picks.push(value);",
    "      setSelected(value);",
    "    },",
    "  });",
    "}",
    'const host = document.createElement("div");',
    'host.id = "filter-fixture";',
    "document.body.appendChild(host);",
    "createRoot(host).render(createElement(Caller));",
  ].join("\n");
  return esbuild.buildSync({
    stdin: { contents: entry, resolveDir: ROOT, loader: "js" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    tsconfig: path.join(ROOT, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  }).outputFiles[0].text;
}

const PHONE = { width: 390, height: 844 };

/** The header's nav, in order: [label, href]. */
const NAV: [string, string][] = [
  ["Work", "/work"],
  ["Seth", "/seth"],
  ["Christine", "/christine"],
  ["Writing", "/blog"],
  ["Start a project", "/contact"],
];

/** An arrow glyph at the end of a label: →, ↓, ↗, ⟶, ➔ and the like. */
const TRAILING_ARROW = /[←-⇿➔-➿⟰-⟿⤀-⥿⬀-⬯]\s*$/u;

/** The module types the app builds: TypeScript and JavaScript, any flavour. */
const MODULE_FILE = /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/;
const MODULE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

/**
 * The module specifiers a file names, read from its TypeScript syntax tree,
 * so comments and strings never count and every form does: `import … from`,
 * a bare `import "x"` (comments or not), `export … from`, `import x =
 * require("x")`, a dynamic `import("x")` and `require("x")`.
 */
function moduleSpecifiers(file: string, source: string): string[] {
  const kind = /\.tsx$/.test(file)
    ? ts.ScriptKind.TSX
    : /\.jsx$/.test(file)
      ? ts.ScriptKind.JSX
      : /\.[cm]?ts$/.test(file)
        ? ts.ScriptKind.TS
        : ts.ScriptKind.JS;
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    false,
    kind
  );
  const out: string[] = [];
  const literal = (node: ts.Node | undefined) => {
    if (node && ts.isStringLiteralLike(node)) out.push(node.text);
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      literal(node.moduleSpecifier);
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    )
      literal(node.moduleReference.expression);
    else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    )
      literal(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return out;
}

/**
 * The modules a module reaches through local imports (`@/` and relative),
 * relative to `root`. A local import that resolves to no file at all is
 * reported in `missing`, so an unfollowed import cannot pass unseen; one that
 * resolves to an asset (CSS, an image) is not a module and is not followed.
 */
function localImports(
  entry: string,
  root = ROOT,
  seen = new Set<string>(),
  missing: string[] = []
): { modules: Set<string>; missing: string[] } {
  if (seen.has(entry)) return { modules: seen, missing };
  seen.add(entry);
  const source = readFileSync(path.join(root, entry), "utf8");
  const specifiers = moduleSpecifiers(entry, source);
  const isFile = (f: string) =>
    existsSync(path.join(root, f)) && statSync(path.join(root, f)).isFile();
  for (const spec of specifiers) {
    let base: string | null = null;
    if (spec.startsWith("@/")) base = spec.slice(2);
    else if (spec.startsWith("."))
      base = path.posix.join(path.posix.dirname(entry), spec);
    if (!base) continue;
    // TypeScript's ESM style names the emitted file: "./x.js" is ./x.ts.
    const emitted = /\.[cm]?jsx?$/.test(base)
      ? [".ts", ".tsx", ".mts", ".cts"].map((e) =>
          base!.replace(/\.[cm]?jsx?$/, e)
        )
      : [];
    const candidates = [
      base,
      ...emitted,
      ...MODULE_EXTENSIONS.map((e) => `${base}${e}`),
      ...MODULE_EXTENSIONS.map((e) => `${base}/index${e}`),
    ];
    const file = candidates.find((f) => MODULE_FILE.test(f) && isFile(f));
    if (file) localImports(file, root, seen, missing);
    else if (!isFile(base)) missing.push(`${entry}: ${spec}`);
  }
  return { modules: seen, missing };
}

/**
 * A selector list's members, split at top-level commas and sorted, so two
 * lists that select the same things in another order or spacing compare equal.
 */
function selectorList(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = "";
  for (const ch of list) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === "," && depth === 0) {
      out.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  out.push(current.trim());
  return out.filter(Boolean).sort();
}

/** The board's footer: its copy, and its links as [label, href]. */
function boardFooter(board: string) {
  const html = readFileSync(path.join(ROOT, "docs/boards", board), "utf8");
  const footer = /<footer[\s\S]*?<\/footer>/.exec(html)?.[0] ?? "";
  const text = (s: string) =>
    s
      .replace(/<[^>]+>/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim();
  const anchors = [
    ...footer.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g),
  ].map((m) => [text(m[2]), m[1]]);
  return { copy: text(footer), links: anchors };
}

/** Left edges at the shared alignment points: header, first heading, footer. */
async function leftEdges(page: Page, phone: boolean) {
  return page.evaluate((isPhone) => {
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const header = document.querySelector(
      '[data-board-section="chrome/header"]'
    )!;
    const anchor = isPhone
      ? [...header.querySelectorAll("button")].find(
          (b) => visible(b) && /theme$/.test(b.getAttribute("aria-label") ?? "")
        )
      : header.querySelector('a[aria-label="StudioSC, home"]');
    const heading = [
      ...document.querySelectorAll("main h1, main h2, main h3, main h4"),
    ].find(visible);
    const footer = document.querySelector(
      '[data-board-section="chrome/footer"] p'
    );
    return {
      header: anchor?.getBoundingClientRect().left ?? NaN,
      heading: heading?.getBoundingClientRect().left ?? NaN,
      footer: footer?.getBoundingClientRect().left ?? NaN,
    };
  }, phone);
}

/** How long the geometry wait may take, font loading and sampling together. */
const GEOMETRY_DEADLINE_MS = 10_000;

/**
 * Waits until the boxes leftEdges measures (header anchor, first visible
 * heading, footer line) hold still: after document.fonts.ready, all three
 * match on two consecutive animation frames. Any movement starts the count
 * again. One deadline, started when the wait begins, covers fonts and
 * sampling; past it the wait rejects and says what it was waiting on.
 * Resolves with the page's clock at the frame the boxes settled.
 */
async function waitForStableGeometry(
  page: Page,
  phone: boolean,
  deadlineMs = GEOMETRY_DEADLINE_MS
): Promise<number> {
  return page.evaluate(
    async ({ isPhone, deadline }) => {
      const visible = (el: Element) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const boxes = () => {
        const header = document.querySelector(
          '[data-board-section="chrome/header"]'
        );
        const anchor = !header
          ? null
          : isPhone
            ? [...header.querySelectorAll("button")].find(
                (b) =>
                  visible(b) &&
                  /theme$/.test(b.getAttribute("aria-label") ?? "")
              )
            : header.querySelector('a[aria-label="StudioSC, home"]');
        const found: [string, Element | null | undefined][] = [
          ["header", anchor],
          [
            "heading",
            [
              ...document.querySelectorAll(
                "main h1, main h2, main h3, main h4"
              ),
            ].find(visible),
          ],
          [
            "footer",
            document.querySelector('[data-board-section="chrome/footer"] p'),
          ],
        ];
        const missing = found.filter(([, el]) => !el).map(([name]) => name);
        if (missing.length) return { missing, key: "" };
        return {
          missing,
          key: JSON.stringify(
            found.map(([, el]) => {
              const r = el!.getBoundingClientRect();
              return [r.left, r.top, r.width, r.height];
            })
          ),
        };
      };
      let waitingOn = "fonts still loading";
      let timer = 0;
      const late = new Promise<never>((_, reject) => {
        timer = window.setTimeout(
          () =>
            reject(
              new Error(`geometry not ready after ${deadline}ms: ${waitingOn}`)
            ),
          deadline
        );
      });
      const frame = () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      try {
        await Promise.race([document.fonts.ready, late]);
        waitingOn = "no frame sampled yet";
        let last: string | null = null;
        for (;;) {
          await Promise.race([frame(), late]);
          const now = boxes();
          if (now.missing.length) {
            last = null;
            waitingOn = `missing: ${now.missing.join(", ")}`;
            continue;
          }
          if (now.key === last) return performance.now();
          last = now.key;
          waitingOn = "still moving";
        }
      } finally {
        clearTimeout(timer);
      }
    },
    { isPhone: phone, deadline: deadlineMs }
  );
}

/** Opens a route for "one left edge": no networkidle, then the geometry wait. */
async function openStill(page: Page, route: string, phone: boolean) {
  await stubVercelInsights(page);
  const response = await page.goto(route);
  await waitForStableGeometry(page, phone);
  return response;
}

/** The "one left edge" check: heading and footer within 1px of the header. */
function expectOneLeftEdge(
  edges: Awaited<ReturnType<typeof leftEdges>>,
  at: string
) {
  expect(Number.isFinite(edges.header), `${at}: header`).toBe(true);
  expect(
    Math.abs(edges.heading - edges.header),
    `${at}: heading`
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(edges.footer - edges.header),
    `${at}: footer`
  ).toBeLessThanOrEqual(1);
}

/** Every file under `dir`, repo-relative. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(ROOT, dir), {
    withFileTypes: true,
  })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(rel));
    else out.push(rel);
  }
  return out;
}

/** The files PRV-4 may change (AC12), and the ticket it commits. */
const SCOPE = [
  "app/layout.tsx",
  "app/not-found.tsx",
  "lib/theme.ts",
  "lib/links.ts",
  "components/layout/",
  "components/ui/",
  "components/contact/ContactForm.tsx",
  "e2e/fixtures/perf-baseline.json",
  "e2e/guards.spec.ts",
  "docs/boards/sections.json",
  "docs/boards/merged.json",
  "e2e/chrome.spec.ts",
  "e2e/navigation.spec.ts",
  "docs/tickets/PRV-4.md",
];

/** Files PRV-4 may change only where a line calls a changed primitive. */
const CALLERS = [
  "app/work/page.tsx",
  "app/work/[slug]/page.tsx",
  "app/blog/page.tsx",
  "app/about/page.tsx",
  "app/contact/page.tsx",
  "app/privacy/hermes-personal-assistant/page.tsx",
  "components/home/Hero.tsx",
  "components/home/ProjectCard.tsx",
  "app/page.tsx",
];

/** A caller's import of a changed primitive, and the removed export. */
const PRIMITIVE_IMPORT =
  /^\s*import \w+ from "@\/components\/(?:ui|layout)\/(?:StatusBadge|StatusText|CtaLink|PageHeader)";?\s*$/;
const NAMES_INSTAGRAM = /\bINSTAGRAM\b/;
const PRIMITIVE_TAG = /<(StatusBadge|StatusText|CtaLink|PageHeader)\b/g;

/**
 * The primitive migrations PRV-4 makes in its callers: what each call becomes
 * and the props it may lose or gain. Every other prop, and the children, must
 * stay as they were.
 */
const MIGRATIONS: Record<
  string,
  { to: string; drop: string[]; add: string[] }
> = {
  StatusBadge: { to: "StatusText", drop: [], add: ["className"] },
  StatusText: { to: "StatusText", drop: [], add: [] },
  CtaLink: { to: "CtaLink", drop: ["size"], add: [] },
  PageHeader: { to: "PageHeader", drop: ["label"], add: [] },
};

/** Comment text a caller line may lose and otherwise stay the same. */
const DROPPED = [/ Sized `sm` to fit a three-column card\./g];

/** A bare wrapper that only held a replaced primitive. */
const PRIMITIVE_WRAPPER = /^\s*(?:<span\b[^>]*>|<\/span>|\{\w+ && \(|\)\})\s*$/;

/** An outer content wrapper: one element with only a class list. */
const WRAPPER_LINE = /^\s*<(section|div) className="([^"]*)">\s*$/;

/** The classes that set the shared left edge (AC1). */
const ALIGNMENT_CLASS = /^(?:md:)?(?:px-\S+|max-w-\S+|mx-auto|box-content)$/;

/** The callers whose outer content wrappers may move to the shared edge. */
const WRAPPER_FILES = [
  "components/home/Hero.tsx",
  "components/home/ProjectCard.tsx",
  "app/page.tsx",
];

/**
 * Outside AC12's list, a Known gap: AC1's one left edge needs the /work
 * page's own outer wrapper too, so that one line, and only its alignment
 * classes, may change.
 */
const WORK_PAGE = "app/work/page.tsx";

/** The index just past the `{…}` that opens at text[at]. */
function pastBraces(text: string, at: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = at; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return i + 1;
  }
  return text.length;
}

/** A JSX attribute list as name to source, whitespace collapsed. */
function jsxProps(attrs: string): Record<string, string> {
  const props: Record<string, string> = {};
  let i = 0;
  let spreads = 0;
  while (i < attrs.length) {
    if (/\s/.test(attrs[i])) {
      i++;
      continue;
    }
    if (attrs[i] === "{") {
      const end = pastBraces(attrs, i);
      props[`{spread ${spreads++}}`] = attrs.slice(i, end).replace(/\s+/g, " ");
      i = end;
      continue;
    }
    const name = /^[\w:.-]+/.exec(attrs.slice(i))?.[0];
    if (!name) {
      props[`{unparsed ${i}}`] = attrs.slice(i);
      break;
    }
    i += name.length;
    if (attrs[i] !== "=") {
      props[name] = "true";
      continue;
    }
    i++;
    if (attrs[i] === "{") {
      const end = pastBraces(attrs, i);
      props[name] = attrs.slice(i, end).replace(/\s+/g, " ");
      i = end;
    } else {
      const end = attrs.indexOf(attrs[i], i + 1);
      props[name] = attrs.slice(i, end + 1);
      i = end + 1;
    }
  }
  return props;
}

interface PrimitiveCall {
  tag: string;
  /** Its first and last lines, 0-based. */
  first: number;
  last: number;
  props: Record<string, string>;
  /** Its children's source, whitespace collapsed. */
  children: string;
}

/** Every call of a changed primitive in a file, in order. */
function primitiveCalls(lines: string[]): PrimitiveCall[] {
  const src = lines.join("\n");
  const lineAt = (pos: number) => src.slice(0, pos).split("\n").length - 1;
  const calls: PrimitiveCall[] = [];
  for (const m of src.matchAll(PRIMITIVE_TAG)) {
    const tag = m[1];
    const from = m.index + 1 + tag.length;
    let quote: string | null = null;
    let open = src.length;
    let selfClosing = false;
    for (let i = from; i < src.length; i++) {
      const ch = src[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "{") i = pastBraces(src, i) - 1;
      else if (ch === "/" && src[i + 1] === ">") {
        open = i + 2;
        selfClosing = true;
        break;
      } else if (ch === ">") {
        open = i + 1;
        break;
      }
    }
    const attrs = src.slice(from, selfClosing ? open - 2 : open - 1);
    let end = open;
    let children = "";
    if (!selfClosing) {
      const close = src.indexOf(`</${tag}>`, open);
      end = close < 0 ? src.length : close + tag.length + 3;
      children = src.slice(open, close < 0 ? src.length : close);
    }
    calls.push({
      tag,
      first: lineAt(m.index),
      last: lineAt(end - 1),
      props: jsxProps(attrs),
      children: children.replace(/\s+/g, " ").trim(),
    });
  }
  return calls;
}

/**
 * For each version's lines: inside a primitive call, whether that call is a
 * permitted migration of its counterpart (paired in order: the k-th
 * StatusBadge before with the k-th StatusText after, and so on). Lines
 * outside every call are absent.
 */
function callLines(before: string[], after: string[]) {
  const old = primitiveCalls(before);
  const now = primitiveCalls(after);
  const group = (c: PrimitiveCall, migrated: boolean) =>
    migrated ? MIGRATIONS[c.tag].to : c.tag;
  const omit = (props: Record<string, string>, keys: string[]) =>
    Object.fromEntries(
      Object.entries(props).filter(([k]) => !keys.includes(k))
    );
  const same = (a: Record<string, string>, b: Record<string, string>) =>
    JSON.stringify(Object.entries(a).sort()) ===
    JSON.stringify(Object.entries(b).sort());
  const oldOk = new Map<number, boolean>();
  const nowOk = new Map<number, boolean>();
  const mark = (map: Map<number, boolean>, c: PrimitiveCall, ok: boolean) => {
    for (let l = c.first; l <= c.last; l++)
      map.set(l, (map.get(l) ?? true) && ok);
  };
  for (const name of new Set(Object.values(MIGRATIONS).map((m) => m.to))) {
    const from = old.filter((c) => group(c, true) === name);
    const to = now.filter((c) => group(c, false) === name);
    for (let k = 0; k < Math.max(from.length, to.length); k++) {
      const a = from[k];
      const b = to[k];
      let ok = Boolean(a && b);
      if (a && b) {
        const rule = MIGRATIONS[a.tag];
        ok =
          b.tag === rule.to &&
          a.children === b.children &&
          rule.drop.every((key) => !(key in b.props)) &&
          same(omit(a.props, rule.drop), omit(b.props, rule.add));
      }
      if (a) mark(oldOk, a, ok);
      if (b) mark(nowOk, b, ok);
    }
  }
  return { oldOk, nowOk };
}

interface Hunk {
  removed: { at: number; text: string }[];
  added: { at: number; text: string }[];
}

/** A -U0 diff's hunks, with 0-based line numbers in each version. */
function parseHunks(diff: string): Hunk[] {
  const out: Hunk[] = [];
  let r = 0;
  let a = 0;
  for (const line of diff.split("\n")) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (head) {
      out.push({ removed: [], added: [] });
      r = Number(head[1]) - 1;
      a = Number(head[2]) - 1;
    } else if (!out.length || /^(?:---|\+\+\+) /.test(line)) continue;
    else if (line.startsWith("-"))
      out[out.length - 1].removed.push({ at: r++, text: line.slice(1) });
    else if (line.startsWith("+"))
      out[out.length - 1].added.push({ at: a++, text: line.slice(1) });
  }
  return out;
}

/**
 * The changed lines of a caller that no permitted edit explains (AC12). A
 * line inside a primitive call is permitted only when that call is one of
 * the migrations (StatusBadge to StatusText with a class, CtaLink losing
 * `size`, PageHeader losing its `label` eyebrow) and its other props and
 * children are unchanged. Outside calls: the primitive's import, the removed
 * export, a bare wrapper that held a migrated call, the comment about the
 * removed size, and, in the files allowed it, an outer wrapper that changes
 * only its alignment classes.
 */
function strayCallerLines(
  file: string,
  fork: string,
  head: string,
  diff: string
): string[] {
  const before = fork.split("\n");
  const after = head.split("\n");
  const { oldOk, nowOk } = callLines(before, after);
  const heldPrimitive = (
    lines: string[],
    ok: Map<number, boolean>,
    at: number
  ) =>
    PRIMITIVE_WRAPPER.test(lines[at]) &&
    [at - 1, at + 1].some((n) => ok.get(n) === true);
  const drop = (text: string) =>
    DROPPED.reduce((t, pattern) => t.replace(pattern, ""), text);
  const stray: string[] = [];
  let workWrappers = 0;
  for (const hunk of parseHunks(diff)) {
    // Outer wrappers pair up in order: same element, alignment classes only.
    const wrappers = (side: Hunk["removed"]) =>
      side.filter((l) => WRAPPER_LINE.test(l.text));
    const oldWrappers = wrappers(hunk.removed);
    const newWrappers = wrappers(hunk.added);
    const moved = new Set<string>();
    oldWrappers.forEach((old, k) => {
      const next = newWrappers[k];
      if (!next || oldWrappers.length !== newWrappers.length) return;
      const [, oldTag, oldClass] = WRAPPER_LINE.exec(old.text)!;
      const [, newTag, newClass] = WRAPPER_LINE.exec(next.text)!;
      const oldSet = new Set(oldClass.split(/\s+/));
      const newSet = new Set(newClass.split(/\s+/));
      const changed = [
        ...[...oldSet].filter((c) => !newSet.has(c)),
        ...[...newSet].filter((c) => !oldSet.has(c)),
      ];
      const allowed =
        WRAPPER_FILES.includes(file) ||
        (file === WORK_PAGE &&
          /^\s*return \($/.test(after[next.at - 1] ?? "") &&
          ++workWrappers === 1);
      if (
        allowed &&
        oldTag === newTag &&
        changed.every((c) => ALIGNMENT_CLASS.test(c))
      ) {
        moved.add(`-${old.at}`);
        moved.add(`+${next.at}`);
      }
    });
    for (const { at, text } of hunk.removed) {
      const ok = oldOk.has(at)
        ? oldOk.get(at)!
        : moved.has(`-${at}`) ||
          PRIMITIVE_IMPORT.test(text) ||
          NAMES_INSTAGRAM.test(text) ||
          heldPrimitive(before, oldOk, at) ||
          hunk.added.some((l) => drop(text) === l.text && drop(text) !== text);
      if (!ok) stray.push(`${file}: -${text.trim()}`);
    }
    for (const { at, text } of hunk.added) {
      const ok = nowOk.has(at)
        ? nowOk.get(at)!
        : moved.has(`+${at}`) ||
          PRIMITIVE_IMPORT.test(text) ||
          NAMES_INSTAGRAM.test(text) ||
          hunk.removed.some(
            (l) => drop(l.text) === text && drop(l.text) !== l.text
          );
      if (!ok) stray.push(`${file}: +${text.trim()}`);
    }
  }
  return stray;
}

const SPEC_FILE = "e2e/chrome.spec.ts";

/** PRV-4's own PR, or why its one-time checks skip. */
function ownPr(): { range: PrRange } | { skip: string } {
  const range = prRange();
  if (!range) return { skip: "a push build has no PR to judge" };
  if (existsAt(range.base, SPEC_FILE))
    return { skip: `${range.base} already holds ${SPEC_FILE}` };
  return { range };
}

/**
 * In the page: for each project, every place it appears and the status words
 * there. A place is the largest block around one of its case links that
 * holds no other project's case link and stays inside its section (a row,
 * a card); on its own case page (`caseSlug`) the place is `main`. A status
 * word is an innermost visible element whose whole text is one of `words`.
 */
function projectStatuses({
  slugs,
  words,
  caseSlug,
  within,
}: {
  slugs: string[];
  words: string[];
  caseSlug: string | null;
  within?: string;
}) {
  const main = document.querySelector(within ?? "main")!;
  const text = (el: Element) => (el.textContent ?? "").trim();
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    return (
      r.width > 0 &&
      r.height > 0 &&
      getComputedStyle(el).visibility !== "hidden"
    );
  };
  const caseOf = (a: Element) => {
    const href = a.getAttribute("href") ?? "";
    const path = new URL(href, location.href).pathname;
    return /^\/work\/([^/]+)\/?$/.exec(path)?.[1] ?? null;
  };
  const casesIn = (el: Element) =>
    new Set(
      [...el.querySelectorAll("a[href]")]
        .map(caseOf)
        .filter((s): s is string => s !== null)
    );
  const boundary = (el: Element) =>
    el === main || el.matches("section, [role='region'], body");
  const statusesIn = (root: Element) =>
    [...root.querySelectorAll("*")]
      .filter(
        (el) =>
          words.includes(text(el)) &&
          ![...el.children].some((c) => text(c) === text(el)) &&
          visible(el)
      )
      .map((el) => {
        const own = getComputedStyle(el);
        const parent = getComputedStyle(el.parentElement!);
        const pseudo = (at: string) => getComputedStyle(el, at).content;
        return {
          text: text(el),
          children: el.childElementCount,
          before: pseudo("::before"),
          after: pseudo("::after"),
          colourOwn: own.color === parent.color,
          background: own.backgroundColor,
        };
      });
  return slugs.map((slug) => {
    if (slug === caseSlug) return { slug, places: [statusesIn(main)] };
    const places = new Set<Element>();
    for (const link of main.querySelectorAll("a[href]")) {
      if (caseOf(link) !== slug) continue;
      let place: Element = link;
      while (
        place.parentElement &&
        !boundary(place.parentElement) &&
        [...casesIn(place.parentElement)].every((s) => s === slug)
      )
        place = place.parentElement;
      places.add(place);
    }
    return { slug, places: [...places].map(statusesIn) };
  });
}

/**
 * D9, the PRV-4 desktop header's deviation: Seth and Christine wait for
 * PRV-10. Its selector agrees with the row's PRV-10 hide rule, and the
 * references made with it pending show neither link.
 */
function deferredLinks(dir: string, sections: Sections) {
  const d9 = loadBoards(dir).deviations.find(
    (d) =>
      d.section.includes("chrome/header") &&
      d.property === "later" &&
      d.expires === "PRV-10"
  );
  expect(
    d9,
    "a later deviation on chrome/header expiring with PRV-10"
  ).toBeTruthy();
  // It hides exactly what the row's PRV-10 rule hides, however PRV-27 or
  // a later ticket words the selector.
  const later = sections.rows
    .find((r) => r.id === "chrome/header")
    ?.later?.find((l) => l.ticket === "PRV-10");
  expect(later, "chrome/header has a PRV-10 hide rule").toBeTruthy();
  expect(selectorList(d9!.board)).toEqual(
    selectorList(later!.hide.map((h) => h.selector).join(", "))
  );

  // The references made with D9 pending show neither deferred link; the
  // board as drawn, without it, shows both.
  const DEFERRED = ["Seth", "Christine"];
  const spec = readSpec(path.join(dir, "spec.json"));
  const shows = (r: RowMeasure) =>
    DEFERRED.filter(
      (name) =>
        r.keys.some((k) => k.label === name) ||
        r.copy.split(/\s+/).includes(name)
    );
  const withD9: string[] = [];
  const drawn: string[] = [];
  for (const [board, ref] of Object.entries(spec.boards)) {
    for (const [key, capture] of Object.entries(ref.captures)) {
      const row = capture.rows["chrome/header"];
      if (!row) continue;
      const pending = /\+pre-(.+?)(?:-rm)?$/.exec(key)?.[1].split("+") ?? [];
      if (pending.includes(d9!.id)) {
        withD9.push(`${board} ${key}`);
        expect(shows(row), `${board} ${key}`).toEqual([]);
      } else if (/^\w+\/default$/.test(key) && ref.width === "1440") {
        drawn.push(`${board} ${key}`);
        expect(shows(row), `${board} ${key}`).toEqual(DEFERRED);
      }
    }
  }
  expect(withD9.length, "references made with D9 pending").toBeGreaterThan(0);
  expect(drawn.length, "desktop boards as drawn").toBeGreaterThan(0);
  expect.soft(isAccepted(d9!), `${d9!.id} accepted by the owner`).toBe(true);
}

test.describe("chrome", () => {
  test("theme follows, stores, no flash", async ({ page }) => {
    await stubVercelInsights(page);
    const errors = collectErrors(page);

    // No saved choice: the system setting, on load and when it changes.
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    const gallery = await themeTokens(page, "--gallery");
    expect(await theme(page)).toBe("dark");
    await expect(toggle(page)).toHaveAccessibleName(
      "Switch to the light theme"
    );
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(() => theme(page)).toBe("light");
    await expect(toggle(page)).toHaveAccessibleName("Switch to the dark theme");

    // A choice is stored, survives a reload and beats the system setting.
    await toggle(page).click();
    await expect.poll(() => theme(page)).toBe("dark");
    await expect(toggle(page)).toHaveAccessibleName(
      "Switch to the light theme"
    );
    await page.reload();
    expect(await theme(page)).toBe("dark");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.emulateMedia({ colorScheme: "light" });
    expect(await theme(page)).toBe("dark");
    expect(errors).toEqual([]);

    // The first frame, with hydration held back.
    const cases: [
      string,
      "light" | "dark" | null,
      "light" | "dark",
      boolean,
    ][] = [
      ["saved dark, light system", "dark", "light", false],
      ["saved light, dark system", "light", "dark", false],
      ["no choice, light system", null, "light", false],
      ["no choice, dark system", null, "dark", false],
      ["storage blocked, dark system", null, "dark", true],
    ];
    for (const [name, saved, system, blocked] of cases) {
      const context = await page.context().browser()!.newContext({
        baseURL: test.info().project.use.baseURL,
        colorScheme: system,
      });
      const p = await context.newPage();
      await stubVercelInsights(p);
      await holdHydration(p);
      if (saved) await storeChoice(p, saved);
      if (blocked) await blockStorage(p);
      await recordFirstFrame(p);
      await p.goto("/");
      const expected = saved ?? system;
      const frame = await firstFrame(p);
      expect(frame, name).toEqual({
        theme: expected,
        gallery: gallery[expected],
      });
      await context.close();
    }
  });

  test("theme follows, stores, no flash: storage that throws", async ({
    page,
  }) => {
    await stubVercelInsights(page);
    const errors = collectErrors(page);
    await blockStorage(page);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    expect(await theme(page)).toBe("dark");
    await toggle(page).click();
    await expect.poll(() => theme(page)).toBe("light");
    await expect(toggle(page)).toHaveAccessibleName("Switch to the dark theme");
    // The choice holds for the page though storage could not keep it.
    await page.emulateMedia({ colorScheme: "light" });
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await theme(page)).toBe("light");
    expect(errors).toEqual([]);
  });

  test("theme follows, stores, no flash: a change while hydrating", async ({
    page,
  }) => {
    await stubVercelInsights(page);
    // Hold every Next.js script until the system setting has changed.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/_next\/static\/.*\.js(\?|$)/, async (route) => {
      await held;
      await route.continue();
    });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    expect(await theme(page)).toBe("light");
    await page.emulateMedia({ colorScheme: "dark" });
    // The head script ran before the change; only hydration can catch it.
    expect(await theme(page)).toBe("light");
    release();
    await expect.poll(() => theme(page)).toBe("dark");
    await expect(toggle(page)).toHaveAccessibleName(
      "Switch to the light theme"
    );
  });

  test("theme reveal and its fallbacks", async ({ page }, testInfo) => {
    chromiumOnly(testInfo.project.name);
    await page.setViewportSize(DESKTOP);
    await open(page, "/");
    const errors = collectErrors(page);

    // Keep the transition the toggle starts, to inspect it.
    await page.evaluate(() => {
      const w = window as unknown as { __vt: ViewTransition | null };
      const start = document.startViewTransition.bind(document);
      w.__vt = null;
      document.startViewTransition = (
        update?: ViewTransitionUpdateCallback
      ) => {
        const t = start(update);
        w.__vt = t;
        return t;
      };
    });
    const button = toggle(page);
    const box = (await button.boundingBox())!;
    await button.click();
    const reveal = await page.evaluate(async () => {
      const w = window as unknown as { __vt: ViewTransition | null };
      if (!w.__vt) return null;
      await w.__vt.ready;
      const root = document.documentElement;
      const animations = document
        .getAnimations()
        .filter(
          (a) =>
            (a.effect as KeyframeEffect | null)?.pseudoElement ===
            "::view-transition-new(root)"
        );
      const a = animations[0] as CSSAnimation | undefined;
      const effect = a?.effect as KeyframeEffect | undefined;
      return {
        name: a?.animationName ?? null,
        duration: effect?.getComputedTiming().duration ?? null,
        from: String(effect?.getKeyframes()[0]?.clipPath ?? ""),
        to: String(effect?.getKeyframes().at(-1)?.clipPath ?? ""),
        rx: getComputedStyle(root).getPropertyValue("--rx").trim(),
        ry: getComputedStyle(root).getPropertyValue("--ry").trim(),
      };
    });
    expect(reveal).not.toBeNull();
    expect(reveal!.name).toBe("theme-reveal");
    expect(reveal!.duration).toBe(560);
    // A circle that grows from nothing, centred on the toggle, until it
    // covers the whole viewport.
    const centre = `${box.x + box.width / 2}px ${box.y + box.height / 2}px`;
    expect(reveal!.from).toBe(`circle(0px at ${centre})`);
    const end = /^circle\(([\d.]+)px at (.+)\)$/.exec(reveal!.to);
    expect(end?.[2]).toBe(centre);
    expect(Number(end?.[1])).toBeGreaterThanOrEqual(
      Math.hypot(DESKTOP.width, DESKTOP.height)
    );
    expect(`${reveal!.rx} ${reveal!.ry}`).toBe(centre);
    await expect.poll(() => theme(page)).toBe("dark");

    // Reduced motion: no transition is started, and the theme still changes.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => {
      (window as unknown as { __vt: ViewTransition | null }).__vt = null;
    });
    await toggle(page).click();
    expect(await theme(page)).toBe("light");
    expect(
      await page.evaluate(
        () => (window as unknown as { __vt: ViewTransition | null }).__vt
      )
    ).toBeNull();
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);

    // No startViewTransition: an instant change, with no error.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(() => {
      Reflect.deleteProperty(Document.prototype, "startViewTransition");
    });
    await page.reload();
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => "startViewTransition" in document)).toBe(
      false
    );
    const before = await theme(page);
    await toggle(page).click();
    expect(await theme(page)).toBe(before === "dark" ? "light" : "dark");
    expect(errors).toEqual([]);
  });
});

test.describe("chrome", () => {
  test("status as a word", async ({ page }, testInfo) => {
    chromiumOnly(testInfo.project.name);
    // The shared renderer: the word, and nothing else, for all four.
    const rendered = renderMarkup(
      STATUS_KEYS.map((status) => ({
        module: "components/ui/StatusText.tsx",
        props: { status },
      }))
    );
    expect(rendered).toEqual(
      STATUS_KEYS.map(
        (status) =>
          `<span data-status="${status}">${STATUSES[status].label}</span>`
      )
    );

    // Every project a page shows, found by its case link, has exactly one
    // visible status in its row or card: a word its content record assigns
    // (the label, or on a range plate the plate wording), plain.
    const projects = (await getProjects()).map((p) => ({
      slug: p.slug,
      title: p.title,
      words: [STATUSES[p.status].label, STATUSES[p.status].plateLabel],
      description: p.description,
    }));
    const words = STATUS_KEYS.flatMap((k) => [
      STATUSES[k].label,
      STATUSES[k].plateLabel,
    ]);
    const plain = {
      children: 0,
      before: "none",
      after: "none",
      colourOwn: true,
      background: "rgba(0, 0, 0, 0)",
    };
    const verify = (
      at: string,
      found: Awaited<ReturnType<typeof projectStatuses>>,
      slugs: string[] | "shown"
    ) => {
      const expected =
        slugs === "shown" ? found.filter((f) => f.places.length) : found;
      expect(
        expected.map((f) => f.slug),
        `${at}: projects shown`
      ).not.toEqual([]);
      for (const f of expected) {
        const p = projects.find((x) => x.slug === f.slug)!;
        const where = `${at}: ${p.title}`;
        // A project that should be here and cannot be found fails.
        expect(f.places.length, `${where} found`).toBeGreaterThan(0);
        for (const statuses of f.places) {
          expect(statuses.length, `${where}: one status`).toBe(1);
          const [{ text, ...style }] = statuses;
          expect(p.words, `${where}: its content record's word`).toContain(
            text
          );
          expect(style, `${where}: plain`).toEqual(plain);
        }
      }
    };
    const shows = (slugs: string[], caseSlug: string | null, within?: string) =>
      page.evaluate(projectStatuses, { slugs, words, caseSlug, within });
    const all = projects.map((p) => p.slug);

    // The home rows as the Range board draws them (PRV-11): each name a link
    // in a paragraph, the status beside it, no heading.
    await open(page, "/no-such-page");
    const drawnRows = (statusOf: (i: number) => string) =>
      page.evaluate(
        (rows) => {
          const esc = (t: string) =>
            t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
          document.querySelector("main")!.innerHTML =
            `<section id="work" aria-labelledby="work-title"><div><h2 id="work-title">Every project</h2><a href="/work">All case studies</a></div><ul>` +
            rows
              .map(
                (r) =>
                  `<li style="padding: 0.875rem 0; border-top: 1px solid var(--rule);"><p style="margin: 0; display: flex; justify-content: space-between; align-items: baseline; gap: 1rem;"><span style="display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 0.625rem;"><a href="/work/${r.slug}" aria-label="${esc(r.title)}" style="text-decoration: none; font-weight: 600;">${esc(r.title)}</a></span><span style="flex: 0 0 auto; font-size: 0.875rem; line-height: 1.25rem; font-weight: 600;">${esc(r.status)}</span></p><p style="margin: 0.125rem 0 0; font-size: 0.875rem; color: var(--muted);">${esc(r.description)}</p></li>`
              )
              .join("") +
            `</ul></section>`;
        },
        projects.map((p, i) => ({ ...p, status: statusOf(i) }))
      );
    await drawnRows((i) => projects[i].words[0]);
    verify("drawn home rows", await shows(all, null), all);
    // The same rows with one status missing or wrong are caught.
    await drawnRows((i) => (i === 0 ? "" : projects[i].words[0]));
    const missing = await shows(all, null);
    expect(missing.find((f) => f.slug === all[0])!.places).toEqual([[]]);
    await drawnRows((i) => {
      const other = words.find((w) => !projects[i].words.includes(w))!;
      return i === 0 ? other : projects[i].words[0];
    });
    const wrong = await shows(all, null);
    expect(projects[0].words).not.toContain(
      wrong.find((f) => f.slug === all[0])!.places[0][0].text
    );

    // The site itself.
    // On `/`, only the work list (section #work) is a list of projects with
    // a status each; the page's other sections (the plates, the opener, the
    // case-study calls) link to a case without being a row or a card, so they
    // hold no status by design (PRV-11 put them on `/`).
    const pages: [string, string[] | "shown", string | null, string?][] = [
      ["/", "shown", null, "#work"],
      ["/work", all, null],
      ...all.map((slug): [string, string[], string] => [
        `/work/${slug}`,
        [slug],
        slug,
      ]),
    ];
    for (const [route, expected, caseSlug, within] of pages) {
      await open(page, route);
      verify(
        route,
        await shows(expected === "shown" ? all : expected, caseSlug, within),
        expected
      );
    }
  });

  test("shared primitives", async ({ page }, testInfo) => {
    chromiumOnly(testInfo.project.name);
    const markup = renderMarkup([
      {
        module: "components/ui/CtaLink.tsx",
        props: { href: "/work" },
        children: "Every project",
      },
      {
        module: "components/ui/CtaLink.tsx",
        props: { href: "/contact", variant: "secondary" },
        children: "Start a project",
      },
      {
        module: "components/layout/PageHeader.tsx",
        props: { title: "Every project", lead: "A lead." },
      },
      {
        module: "components/ui/FilterGroup.tsx",
        props: {
          label: "Filter by status",
          options: [
            { value: "all", label: "All" },
            { value: "live", label: "Live" },
            { value: "in-qa", label: "In QA" },
          ],
          selected: "live",
        },
      },
    ]).join("");
    expect(markup).not.toMatch(/[←-⇿➔-➿⟰-⟿]/u);

    await open(page, "/no-such-page");
    await page.evaluate((html) => {
      document.querySelector("main")!.innerHTML =
        `<div id="fixture">${html}</div>`;
    }, markup);
    const fixture = page.locator("#fixture");
    const ink = await tokenColour(page, "--ink");
    const gallery = await tokenColour(page, "--gallery");

    // CtaLink: both variants, 6px, at least 48px tall.
    for (const [variant, background, border] of [
      ["primary", ink, "0px"],
      ["secondary", "rgba(0, 0, 0, 0)", "1px"],
    ]) {
      const cta = fixture.locator(`[data-cta="${variant}"]`);
      await expect(cta).toHaveCSS("border-top-left-radius", "6px");
      await expect(cta).toHaveCSS("background-color", background);
      await expect(cta).toHaveCSS("border-top-width", border);
      expect((await cta.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    }
    await expect(fixture.locator('[data-cta="primary"]')).toHaveCSS(
      "color",
      gallery
    );

    // PageHeader: the title and the lead, no eyebrow above the title.
    expect(
      await fixture
        .locator("[data-page-header]")
        .evaluate((el) => [...el.children].map((c) => c.tagName))
    ).toEqual(["H1", "P"]);

    // FilterGroup: pills that are toggles, only the picked one pressed and inked.
    const group = fixture.getByRole("group", { name: "Filter by status" });
    const pills = group.getByRole("button");
    await expect(pills).toHaveCount(3);
    expect(
      await pills.evaluateAll((bs) =>
        bs.map((b) => b.getAttribute("aria-pressed"))
      )
    ).toEqual(["false", "true", "false"]);
    for (const [i, background] of [
      "rgba(0, 0, 0, 0)",
      ink,
      "rgba(0, 0, 0, 0)",
    ].entries()) {
      const pill = pills.nth(i);
      await expect(pill).toHaveCSS("background-color", background);
      const b = (await pill.boundingBox())!;
      const radius = parseFloat(
        await pill.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)
      );
      expect(radius).toBeGreaterThanOrEqual(b.height / 2);
    }

    // Operable: in a live caller, a click or the keyboard reports the value,
    // and the caller's new selection is the one pressed.
    await open(page, "/no-such-page");
    await page.addScriptTag({ content: filterFixture() });
    const live = page
      .locator("#filter-fixture")
      .getByRole("group", { name: "Filter by status" });
    const buttons = live.getByRole("button");
    const pressed = () =>
      buttons.evaluateAll((bs) =>
        bs.map((b) => b.getAttribute("aria-pressed"))
      );
    const picks = () =>
      page.evaluate(() => (window as unknown as { __picks: string[] }).__picks);
    await expect.poll(pressed).toEqual(["true", "false", "false"]);
    await live.getByRole("button", { name: "Live" }).click();
    await expect.poll(pressed).toEqual(["false", "true", "false"]);
    await expect(live.getByRole("button", { name: "Live" })).toHaveCSS(
      "background-color",
      ink
    );
    await live.getByRole("button", { name: "In QA" }).click();
    await expect.poll(pressed).toEqual(["false", "false", "true"]);
    await expect(live.getByRole("button", { name: "Live" })).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)"
    );
    await live.getByRole("button", { name: "All" }).focus();
    await page.keyboard.press("Space");
    await expect.poll(pressed).toEqual(["true", "false", "false"]);
    expect(await picks()).toEqual(["live", "in-qa", "all"]);

    // The pages that use PageHeader show no eyebrow either. /work no longer
    // uses PageHeader (the board's work list draws its own heading, filter
    // and count), so it is checked on its own below.
    for (const route of ["/blog", "/about", "/contact"]) {
      await open(page, route);
      expect(
        await page
          .locator("main [data-page-header]")
          .first()
          .evaluate((el) => el.firstElementChild?.tagName),
        route
      ).toBe("H1");
    }
    // /work: its heading is the first thing in its block, with no eyebrow.
    await open(page, "/work");
    expect(
      await page
        .locator("main h1#work-title")
        .evaluate((el) => el.parentElement?.firstElementChild === el),
      "/work: the heading leads its block"
    ).toBe(true);
  });
});

test.describe("chrome", () => {
  test("one left edge", async ({ page }, testInfo) => {
    chromiumOnly(testInfo.project.name);
    for (const route of ["/", "/work"]) {
      for (const viewport of [DESKTOP, PHONE]) {
        await page.setViewportSize(viewport);
        await openStill(page, route, viewport === PHONE);
        const edges = await leftEdges(page, viewport === PHONE);
        const at = `${route} at ${viewport.width}`;
        expectOneLeftEdge(edges, at);
      }
    }
  });

  test("nav and current page", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.startsWith("Mobile"), "desktop nav");
    await page.setViewportSize(DESKTOP);
    await open(page, "/");
    const header = page.locator('[data-board-section="chrome/header"]');
    const home = header.getByRole("link", { name: "StudioSC, home" });
    await expect(home).toHaveAttribute("href", "/");

    const nav = header.getByRole("navigation", { name: "Main" });
    const navLinks = nav.getByRole("link");
    await expect(navLinks).toHaveText(NAV.map(([label]) => label));
    expect(
      await navLinks.evaluateAll((as) => as.map((a) => a.getAttribute("href")))
    ).toEqual(NAV.map(([, href]) => href));

    const start = nav.getByRole("link", { name: "Start a project" });
    const ink = await tokenColour(page, "--ink");
    await expect(start).toHaveCSS("background-color", ink);

    const current = () =>
      nav
        .locator('a[aria-current="page"]')
        .evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    await expect.poll(current).toEqual([]);

    // Client navigation: a value set on this document survives every click.
    await page.evaluate(() => {
      (window as unknown as { __sameDocument: string }).__sameDocument = "yes";
    });
    for (const [label, href] of NAV) {
      await nav.getByRole("link", { name: label }).click();
      await expect(page).toHaveURL(landsOn(href));
      await expect.poll(current).toEqual([href]);
      expect(
        await page.evaluate(
          () =>
            (window as unknown as { __sameDocument?: string }).__sameDocument
        ),
        `${label} navigates on the client`
      ).toBe("yes");
    }

    // Loaded directly, each section and its detail pages mark their link.
    const caseRoute = `/work/${CASE_SLUGS[0]}`;
    const postRoute = BUDGET_ROUTES.find((r) => r.startsWith("/blog/"))!;
    const sections: [string, string | null][] = [
      ["/", null],
      ["/about", null],
      ["/work", "/work"],
      [caseRoute, "/work"],
      ["/blog", "/blog"],
      [postRoute, "/blog"],
      ["/contact", "/contact"],
    ];
    for (const [route, section] of sections) {
      await open(page, route);
      await expect.poll(current, route).toEqual(section ? [section] : []);
      const looks = await nav.getByRole("link").evaluateAll((as) =>
        as.map((a) => {
          const css = getComputedStyle(a);
          return {
            href: a.getAttribute("href"),
            line: css.textDecorationLine,
            thickness: css.textDecorationThickness,
            offset:
              parseFloat(css.textUnderlineOffset) / parseFloat(css.fontSize),
            background: css.backgroundColor,
          };
        })
      );
      for (const link of looks) {
        const at = `${route}: ${link.href}`;
        if (link.href === "/contact") {
          // The call to action keeps its fill, current or not.
          expect(link.background, at).toBe(ink);
          expect(link.line, at).toBe("none");
        } else if (link.href === section) {
          expect(link.line, at).toBe("underline");
          expect(link.thickness, at).toBe("2px");
          expect(link.offset, at).toBeCloseTo(0.45, 2);
        } else {
          expect(link.line, at).toBe("none");
        }
      }
    }
  });

  test.describe("phone", () => {
    test.use({ viewport: PHONE });

    test("phone menu in every project", async ({ page }) => {
      await open(page, "/");
      const header = page.locator('[data-board-section="chrome/header"]');
      const themeButton = toggle(page);
      const wordmark = header.getByRole("link", { name: "StudioSC, home" });
      const menu = header.getByRole("button", { name: "Menu" });
      const panel = page.locator("#phone-menu");
      const [t, w, m] = await Promise.all(
        [themeButton, wordmark, menu].map(async (l) => (await l.boundingBox())!)
      );
      expect(t.x + t.width).toBeLessThanOrEqual(w.x);
      expect(Math.abs(w.x + w.width / 2 - PHONE.width / 2)).toBeLessThanOrEqual(
        1
      );
      expect(m.x).toBeGreaterThanOrEqual(w.x + w.width);

      const isOpen = () => panel.evaluate((el) => el.matches(":popover-open"));
      // A value on this document survives only client navigation.
      await page.evaluate(() => {
        (window as unknown as { __sameDocument: string }).__sameDocument =
          "yes";
      });
      const sameDocument = () =>
        page.evaluate(
          () =>
            (window as unknown as { __sameDocument?: string }).__sameDocument
        );

      // Opens by click, holding the same three links in order.
      await menu.click();
      await expect.poll(isOpen).toBe(true);
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      await expect(panel.getByRole("link")).toHaveText(NAV.map(([l]) => l));
      expect(
        await panel
          .getByRole("link")
          .evaluateAll((as) => as.map((a) => a.getAttribute("href")))
      ).toEqual(NAV.map(([, href]) => href));

      // A link reaches its page and closes the panel; reopened, it is current.
      await panel.getByRole("link", { name: "Work" }).click();
      await expect(page).toHaveURL("/work");
      await expect.poll(isOpen).toBe(false);
      expect(await sameDocument()).toBe("yes");
      await menu.click();
      await expect.poll(isOpen).toBe(true);
      await expect(panel.getByRole("link", { name: "Work" })).toHaveAttribute(
        "aria-current",
        "page"
      );

      // Escape from inside the panel closes it and gives focus back to Menu.
      await panel.getByRole("link", { name: "Writing" }).focus();
      await expect(panel.getByRole("link", { name: "Writing" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect.poll(isOpen).toBe(false);
      await expect(menu).toBeFocused();
      await expect(menu).toHaveAttribute("aria-expanded", "false");

      // It opens from the keyboard too.
      await menu.focus();
      await page.keyboard.press("Enter");
      await expect.poll(isOpen).toBe(true);
      await page.keyboard.press("Tab");
      await expect(panel.getByRole("link", { name: "Work" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect.poll(isOpen).toBe(false);
      await expect(menu).toBeFocused();

      // A click outside closes it.
      await menu.click();
      await expect.poll(isOpen).toBe(true);
      await page.mouse.click(PHONE.width / 2, PHONE.height - 40);
      await expect.poll(isOpen).toBe(false);

      // So does navigating.
      await menu.click();
      await expect.poll(isOpen).toBe(true);
      await page.goBack();
      await expect(page).toHaveURL("/");
      await expect.poll(isOpen).toBe(false);
      expect(await sameDocument(), "history stays on the client").toBe("yes");
    });
  });

  test("plain chrome", async ({ page }, testInfo) => {
    chromiumOnly(testInfo.project.name);
    // No arrow glyph ends a header, footer or CTA label.
    const routes = [
      "/",
      "/work",
      `/work/${CASE_SLUGS[0]}`,
      "/blog",
      "/about",
      "/contact",
      "/no-such-page",
    ];
    for (const viewport of [DESKTOP, PHONE]) {
      await page.setViewportSize(viewport);
      for (const route of routes) {
        await open(page, route);
        const labels = await page
          .locator(
            '[data-board-section="chrome/header"] :is(a, button), [data-board-section="chrome/footer"] a, [data-cta]'
          )
          .evaluateAll((els) => els.map((el) => el.textContent ?? ""));
        expect(labels.length, route).toBeGreaterThan(0);
        expect(
          labels.filter((l) => TRAILING_ARROW.test(l)),
          `${route} at ${viewport.width}`
        ).toEqual([]);
      }
    }

    // The walker follows every module type and import form the app builds.
    const fixture = mkdtempSync(path.join(tmpdir(), "prv4-imports-"));
    try {
      const put = (file: string, text: string) => {
        mkdirSync(path.dirname(path.join(fixture, file)), { recursive: true });
        writeFileSync(path.join(fixture, file), text);
      };
      put(
        "entry.tsx",
        [
          'import type { A } from "./types";',
          'import "./side-effect";',
          'import {\n  b,\n} from "@/b.js";',
          'export { c } from "./c";',
          'const d = import("./d");',
          'const e = require("./e");',
          'import "./style.css";',
          'import /* setup */ "./setup";',
          '// For example, import "./not-an-import";',
          '/* or require("./nor-this") */',
          "const text = 'import \"./a-string\"';",
          "import f = require('./f');",
        ].join("\n")
      );
      put("types.ts", "export type A = 1;");
      put("side-effect.jsx", '"use client";\nimport "framer-motion";');
      put("b.ts", "export const b = 1;");
      put("c/index.mjs", "export const c = 1;");
      put("d.cjs", "module.exports = 1;");
      put("e.js", "module.exports = 1;");
      put("style.css", "");
      put("setup.ts", "export {};");
      put("f.cts", "export = 1;");
      const walked = localImports("entry.tsx", fixture);
      expect([...walked.modules].sort()).toEqual([
        "b.ts",
        "c/index.mjs",
        "d.cjs",
        "e.js",
        "entry.tsx",
        "f.cts",
        "setup.ts",
        "side-effect.jsx",
        "types.ts",
      ]);
      expect(walked.missing).toEqual([]);
      put("entry.tsx", 'import "./gone";');
      expect(localImports("entry.tsx", fixture).missing).toEqual([
        "entry.tsx: ./gone",
      ]);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }

    // What the chrome is built from: no framer-motion, and only the theme
    // toggle and the menu's route handler run on the client.
    const walks = [
      "app/layout.tsx",
      "app/not-found.tsx",
      "components/ui/CtaLink.tsx",
      "components/layout/PageHeader.tsx",
      "components/ui/StatusText.tsx",
      "components/ui/FilterGroup.tsx",
    ].map((entry) => localImports(entry));
    expect(walks.flatMap((w) => w.missing)).toEqual([]);
    const files = [...new Set(walks.flatMap((w) => [...w.modules]))].sort();
    expect(files).toContain("components/layout/Header.tsx");
    expect(files).toContain("components/layout/Footer.tsx");
    const source = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
    expect(
      files.filter((f) => /["']framer-motion(?:\/[^"']*)?["']/.test(source(f)))
    ).toEqual([]);
    expect(
      files.filter((f) => /^\s*["']use client["']/.test(source(f)))
    ).toEqual([
      "components/layout/MenuRouteHandler.tsx",
      "components/ui/ThemeToggle.tsx",
    ]);
  });

  test("footer matches the boards", async ({ page }, testInfo) => {
    chromiumOnly(testInfo.project.name);
    const year = String(new Date().getFullYear());
    const boards = {
      1440: boardFooter("pages-work-desktop.dc.html"),
      390: boardFooter("pages-work-phone.dc.html"),
    } as const;
    for (const viewport of [DESKTOP, PHONE]) {
      const board = boards[viewport.width as 1440 | 390];
      for (const choice of ["light", "dark"]) {
        const context = await page.context().browser()!.newContext({
          baseURL: testInfo.project.use.baseURL,
          viewport,
        });
        const p = await context.newPage();
        await storeChoice(p, choice);
        await open(p, "/work");
        const at = `${viewport.width} ${choice}`;
        expect(await theme(p), at).toBe(choice);
        const footer = p.locator('[data-board-section="chrome/footer"]');
        const copy = (
          await footer.evaluate((el) => (el as HTMLElement).innerText)
        )
          .replace(/\s+/g, " ")
          .trim();
        expect(copy, at).toBe(board.copy.replace("© 2026", `© ${year}`));
        const siteLinks = await footer
          .locator("a")
          .evaluateAll((as) =>
            as.map((a) => [
              (a.textContent ?? "").trim(),
              a.getAttribute("href") ?? "",
            ])
          );
        expect(siteLinks, at).toEqual(board.links);

        // Colours from the theme: ink links, muted tagline.
        const ink = await tokenColour(p, "--ink");
        const muted = await tokenColour(p, "--muted");
        await expect(footer.getByRole("link", { name: "Work" })).toHaveCSS(
          "color",
          ink
        );
        await expect(
          footer.getByText("Seth builds. Christine tests.")
        ).toHaveCSS("color", muted);

        // Layout: desktop sets the brand beside the links (3 to 9 columns);
        // a phone stacks them, with the links in two columns.
        const box = async (name: string) =>
          (await footer
            .getByRole("link", { name, exact: true })
            .boundingBox())!;
        const brand = (await footer
          .getByText("StudioSC", { exact: true })
          .boundingBox())!;
        const work = await box("Work");
        const writing = await box("Writing");
        const about = await box("About");
        if (viewport === DESKTOP) {
          expect(Math.abs(work.y - brand.y), at).toBeLessThanOrEqual(1);
          expect(work.x, at).toBeGreaterThan(brand.x + brand.width);
          expect(Math.abs(writing.y - work.y), at).toBeLessThanOrEqual(1);
          const nav = (await footer
            .getByRole("navigation", { name: "Footer" })
            .boundingBox())!;
          expect(nav.width / brand.width, at).toBeCloseTo(876 / 292, 1);
        } else {
          expect(work.y, at).toBeGreaterThan(brand.y + brand.height);
          expect(Math.abs(work.x - brand.x), at).toBeLessThanOrEqual(1);
          expect(Math.abs(writing.y - work.y), at).toBeLessThanOrEqual(1);
          expect(writing.x, at).toBeGreaterThan(work.x + work.width - 1);
          expect(Math.abs(about.x - work.x), at).toBeLessThanOrEqual(1);
          expect(work.height, at).toBeGreaterThanOrEqual(44);
        }
        await context.close();
      }
    }
  });

  test("PRV-4 fidelity rows", async ({ browser, baseURL }, testInfo) => {
    chromiumOnly(testInfo.project.name);
    test.setTimeout(30 * 60_000);
    const dir = path.join(ROOT, "docs/boards");
    const sections = readJson<Sections>(path.join(dir, "sections.json"));
    const rows = ["chrome/header", "chrome/footer"];
    for (const id of rows) {
      const row = sections.rows.find((r) => r.id === id);
      expect(row?.ticket, id).toBe("PRV-4");
      expect(row?.built, id).toBe(true);
    }
    const merged = readJson<string[]>(path.join(dir, "merged.json"));
    expect(merged).toContain("PRV-4");

    // The desktop header's PRV-4 reference: Seth and Christine wait for PRV-10
    // (until PRV-10 merges and the deviation expires).
    if (!merged.includes("PRV-10")) deferredLinks(dir, sections);

    const result = await checkSite({
      dir,
      baseURL: baseURL!,
      browser,
      only: { rows },
    });
    // Every row, width and theme ran, in every state the row has.
    const expected = [];
    for (const width of ["1440", "390"])
      for (const t of ["light", "dark"]) {
        for (const s of [
          "default",
          "default-rm",
          "theme-reveal",
          "theme-reveal-rm",
        ])
          expected.push(`chrome/header ${s} ${width} ${t}`);
        for (const s of ["default", "default-rm"])
          expected.push(`chrome/footer ${s} ${width} ${t}`);
      }
    expect([...result.checked].sort()).toEqual(expected.sort());
    expect(result.failures.map(describeFailure)).toEqual([]);
  });
});

test.describe("chrome", () => {
  test("no Instagram links", async ({ page }, testInfo) => {
    chromiumOnly(testInfo.project.name);
    expect(Object.keys(links)).not.toContain("INSTAGRAM");

    for (const file of [
      "components/layout/Footer.tsx",
      "components/contact/ContactForm.tsx",
    ]) {
      expect(readFileSync(path.join(ROOT, file), "utf8"), file).not.toMatch(
        /instagram/i
      );
    }
    await open(page, "/");
    await expect(
      page.locator(
        '[data-board-section="chrome/footer"] a[href*="instagram" i]'
      )
    ).toHaveCount(0);

    // Every Instagram URL in authored source, absolute or scheme-relative,
    // judged by its host: instagram.com or any subdomain. A script source is
    // not a hyperlink. The one post URL is PRV-16's: allowed while it exists,
    // and gone once PRV-16 has merged.
    const url = /(?:\bhttps?:)?\/\/[^\s"'`<>(){}\\]+/gi;
    // A fully qualified name ("instagram.com.") is the same host.
    const instagramHost = (hostname: string) => {
      const host = hostname.toLowerCase().replace(/\.+$/, "");
      return host === "instagram.com" || host.endsWith(".instagram.com");
    };
    const instagram = (href: string) => {
      try {
        return instagramHost(new URL(href, "https://example.invalid").hostname);
      } catch {
        return false;
      }
    };
    const found: string[] = [];
    for (const dir of ["app", "components", "content", "lib"]) {
      for (const file of filesUnder(dir)) {
        if (!/\.(?:[cm]?[jt]sx?|mdx?|json|html?)$/.test(file)) continue;
        const text = readFileSync(path.join(ROOT, file), "utf8");
        for (const m of text.matchAll(url)) {
          if (!instagram(m[0])) continue;
          const before = text.slice(Math.max(0, m.index - 6), m.index);
          if (/src=["']$/.test(before) && /\.js$/.test(m[0])) continue;
          found.push(`${file} ${m[0]}`);
        }
      }
    }
    const MARATHON =
      "content/blog/first-marathon.mdx https://www.instagram.com/p/DUxtiRsARJw/";
    const prv16 = readJson<string[]>(
      path.join(ROOT, "docs/boards/merged.json")
    ).includes("PRV-16");
    expect(found.filter((f) => prv16 || f !== MARATHON)).toEqual([]);

    // The scan itself: both URL forms, by host, and nothing else.
    const sample = [
      '<a href="https://instagram.com/x">',
      '<a href="//www.instagram.com/studiosc">',
      '<a href="https://cdn.instagram.com/y">',
      '<a href="https://www.instagram.com./p/x/">',
      '<a href="https://notinstagram.com/z">',
      '<a href="https://example.com/?u=instagram.com">',
      "// a comment, not a link",
    ].join("\n");
    expect(
      [...sample.matchAll(url)].map((m) => m[0]).filter(instagram)
    ).toEqual([
      "https://instagram.com/x",
      "//www.instagram.com/studiosc",
      "https://cdn.instagram.com/y",
      "https://www.instagram.com./p/x/",
    ]);

    // And on the pages the chrome appears on, no rendered link goes there,
    // judged by the browser's own reading of the host, dot and all.
    await open(page, "/");
    expect(
      await page.evaluate(
        () => new URL("https://www.instagram.com./p/x/").hostname
      )
    ).toBe("www.instagram.com.");
    expect(instagramHost("www.instagram.com.")).toBe(true);
    for (const route of ["/", "/work", "/blog", "/about", "/contact"]) {
      await open(page, route);
      const hosts = await page
        .locator("a[href]")
        .evaluateAll((as) =>
          as.map(
            (a) => new URL(a.getAttribute("href")!, location.href).hostname
          )
        );
      expect(hosts.filter(instagramHost), route).toEqual([]);
    }
  });
});

test.describe("chrome", () => {
  test("changes stay within scope", async ({}, testInfo) => {
    chromiumOnly(testInfo.project.name);

    // The caller check itself, on edits it must and must not allow.
    const check = (
      file: string,
      fork: string[],
      head: string[],
      diff: string[]
    ) =>
      strayCallerLines(file, fork.join("\n"), head.join("\n"), diff.join("\n"));
    const header = (title: string, label: boolean) => [
      "      <PageHeader",
      `        title="${title}"`,
      ...(label ? ['        label="Writing"'] : []),
      '        lead="A lead."',
      "      />",
    ];
    // The eyebrow alone may go; a title edit beside it may not.
    expect(
      check("app/blog/page.tsx", header("Blog", true), header("Blog", false), [
        "@@ -3 +2,0 @@",
        '-        label="Writing"',
      ])
    ).toEqual([]);
    expect(
      check("app/blog/page.tsx", header("Blog", true), header("Notes", false), [
        "@@ -2,2 +2 @@",
        '-        title="Blog"',
        '-        label="Writing"',
        '+        title="Notes"',
      ])
    ).toEqual([
      'app/blog/page.tsx: -title="Blog"',
      'app/blog/page.tsx: -label="Writing"',
      'app/blog/page.tsx: +title="Notes"',
    ]);
    // /work may move its one outer wrapper's alignment, nothing else.
    expect(
      check(
        WORK_PAGE,
        [
          "  return (",
          '    <div className="mx-auto max-w-5xl px-6 py-16">',
          '      <section className="mb-16">',
        ],
        [
          "  return (",
          '    <div className="mx-auto box-content max-w-page px-gutter-phone py-16 md:px-gutter">',
          '      <section className="mb-16 px-gutter">',
        ],
        [
          "@@ -2,2 +2,2 @@",
          '-    <div className="mx-auto max-w-5xl px-6 py-16">',
          '-      <section className="mb-16">',
          '+    <div className="mx-auto box-content max-w-page px-gutter-phone py-16 md:px-gutter">',
          '+      <section className="mb-16 px-gutter">',
        ]
      )
    ).toEqual([
      `${WORK_PAGE}: -<section className="mb-16">`,
      `${WORK_PAGE}: +<section className="mb-16 px-gutter">`,
    ]);
    // A primitive's own migration passes; other edits inside its call fail.
    const github = (copy: string) => [
      "              {project.githubUrl && (",
      '                <CtaLink href={project.githubUrl} variant="secondary">',
      '                  <Github className="h-4 w-4" />',
      `                  ${copy}`,
      "                </CtaLink>",
      "              )}",
    ];
    expect(
      check(
        "app/work/[slug]/page.tsx",
        github("View on GitHub"),
        github("View the code on GitHub"),
        [
          "@@ -4 +4 @@",
          "-                  View on GitHub",
          "+                  View the code on GitHub",
        ]
      )
    ).toEqual([
      "app/work/[slug]/page.tsx: -View on GitHub",
      "app/work/[slug]/page.tsx: +View the code on GitHub",
    ]);
    expect(
      check(
        "components/home/ProjectCard.tsx",
        [
          "            {liveUrl && (",
          '              <CtaLink href={liveUrl} size="sm">',
          "                Visit",
          "              </CtaLink>",
          "            )}",
        ],
        ["            {liveUrl && <CtaLink href={liveUrl}>Visit</CtaLink>}"],
        [
          "@@ -1,5 +1 @@",
          "-            {liveUrl && (",
          '-              <CtaLink href={liveUrl} size="sm">',
          "-                Visit",
          "-              </CtaLink>",
          "-            )}",
          "+            {liveUrl && <CtaLink href={liveUrl}>Visit</CtaLink>}",
        ]
      )
    ).toEqual([]);
    const badge = ["            <StatusBadge status={project.status} />"];
    const text = (status: string) => [
      "            <StatusText",
      `              status={${status}}`,
      '              className="text-sm font-semibold"',
      "            />",
    ];
    const swap = (status: string) => [
      "@@ -1 +1,4 @@",
      "-            <StatusBadge status={project.status} />",
      ...text(status).map((l) => `+${l}`),
    ];
    expect(
      check(
        "app/work/[slug]/page.tsx",
        badge,
        text("project.status"),
        swap("project.status")
      )
    ).toEqual([]);
    expect(
      check("app/work/[slug]/page.tsx", badge, text('"live"'), swap('"live"'))
    ).toEqual([
      "app/work/[slug]/page.tsx: -<StatusBadge status={project.status} />",
      "app/work/[slug]/page.tsx: +<StatusText",
      'app/work/[slug]/page.tsx: +status={"live"}',
      'app/work/[slug]/page.tsx: +className="text-sm font-semibold"',
      "app/work/[slug]/page.tsx: +/>",
    ]);

    // A home wrapper may change alignment classes only.
    expect(
      check(
        "components/home/Hero.tsx",
        ['    <section className="px-6 py-24">'],
        ['    <section className="px-gutter-phone py-10">'],
        [
          "@@ -1 +1 @@",
          '-    <section className="px-6 py-24">',
          '+    <section className="px-gutter-phone py-10">',
        ]
      )
    ).toEqual([
      'components/home/Hero.tsx: -<section className="px-6 py-24">',
      'components/home/Hero.tsx: +<section className="px-gutter-phone py-10">',
    ]);

    const own = ownPr();
    test.skip("skip" in own, "skip" in own ? own.skip : "");
    if (!("range" in own)) return;
    const { base, head } = own.range;
    const fork = git(["merge-base", base, head]).trim();
    const changed = git(["diff", "--name-only", fork, head])
      .split("\n")
      .filter(Boolean);
    expect(
      changed.filter(
        (f) =>
          !CALLERS.includes(f) &&
          !SCOPE.some((s) => (s.endsWith("/") ? f.startsWith(s) : f === s))
      )
    ).toEqual([]);

    // Each changed line in a caller is one of the permitted edits.
    const stray = changed
      .filter((f) => CALLERS.includes(f))
      .flatMap((file) =>
        strayCallerLines(
          file,
          git(["show", `${fork}:${file}`]),
          git(["show", `${head}:${file}`]),
          git(["diff", "-U0", fork, head, "--", file])
        )
      );
    expect(stray).toEqual([]);
  });
});

/** The commit STU-886 starts from: its "one left edge" is the reference. */
const LEFT_EDGE_BASE = "91bb4ac";

const parseSpec = (source: string) =>
  ts.createSourceFile(
    SPEC_FILE,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );

/** A node as its tokens, so layout and trailing commas do not count. */
function shape(node: ts.Node, sf: ts.SourceFile): string {
  const kids = node.getChildren(sf);
  if (!kids.length) return node.getText(sf);
  return kids
    .filter(
      (kid, i) =>
        !(
          node.kind === ts.SyntaxKind.SyntaxList &&
          kid.kind === ts.SyntaxKind.CommaToken &&
          i === kids.length - 1
        )
    )
    .map((kid) => shape(kid, sf))
    .join(" ");
}

/** Every `test("<title>", ...)` call under `root`. */
function testCalls(root: ts.Node, title: string): ts.CallExpression[] {
  const out: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "test" &&
      node.arguments.length >= 2 &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text === title
    ) {
      out.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return out;
}

/** The body of the one test named `title`. */
function testBody(sf: ts.SourceFile, title: string): ts.Block {
  const calls = testCalls(sf, title);
  expect(calls, `one test named "${title}"`).toHaveLength(1);
  const fn = calls[0].arguments[calls[0].arguments.length - 1];
  if (
    !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ||
    !ts.isBlock(fn.body)
  ) {
    throw new Error(`"${title}" has no function body`);
  }
  return fn.body;
}

/** Whether an expression is an `expect(...)` chain, awaited or not. */
function isAssertion(expression: ts.Expression): boolean {
  let e: ts.Expression = expression;
  if (ts.isAwaitExpression(e)) e = e.expression;
  while (ts.isCallExpression(e) || ts.isPropertyAccessExpression(e)) {
    e = e.expression;
  }
  return ts.isIdentifier(e) && e.text === "expect";
}

/**
 * The assertions a test makes, in source order: its own `expect(...)`
 * statements and those of the file's functions it calls.
 */
function assertionsOf(source: string, title: string): string[] {
  const sf = parseSpec(source);
  const functions = new Map<string, ts.Block>();
  for (const s of sf.statements) {
    if (ts.isFunctionDeclaration(s) && s.name && s.body) {
      functions.set(s.name.text, s.body);
    }
  }
  const out: string[] = [];
  const entered = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isExpressionStatement(node) && isAssertion(node.expression)) {
      out.push(shape(node.expression, sf));
      return;
    }
    ts.forEachChild(node, visit);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      const body = functions.get(name);
      if (body && !entered.has(name)) {
        entered.add(name);
        visit(body);
      }
    }
  };
  visit(testBody(sf, title));
  return out;
}

test.describe("chrome", () => {
  test("a planted left-edge misalignment still fails the one left edge check", async ({
    page,
  }, testInfo) => {
    chromiumOnly(testInfo.project.name);
    await page.setViewportSize(DESKTOP);
    const at = `/ at ${DESKTOP.width}`;
    await openStill(page, "/", false);
    expectOneLeftEdge(await leftEdges(page, false), at);

    for (const target of ["heading", "footer"] as const) {
      await openStill(page, "/", false);
      // Shift the element leftEdges reads by 3px, then let it settle.
      await page.evaluate((which) => {
        const el =
          which === "heading"
            ? [
                ...document.querySelectorAll(
                  "main h1, main h2, main h3, main h4"
                ),
              ].find((h) => {
                const r = h.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
              })
            : document.querySelector('[data-board-section="chrome/footer"] p');
        (el as HTMLElement).style.translate = "3px 0";
      }, target);
      await waitForStableGeometry(page, false);
      const edges = await leftEdges(page, false);
      expect(
        Math.abs(edges[target] - edges.header),
        `${target}: planted`
      ).toBeGreaterThan(1);
      let failure = "";
      try {
        expectOneLeftEdge(edges, at);
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
      }
      expect(failure, `${target}: the check fails`).toContain(
        `${at}: ${target}`
      );
    }
  });

  test("the geometry wait only returns once the header, heading and footer boxes hold still for two frames", async ({
    page,
  }, testInfo) => {
    chromiumOnly(testInfo.project.name);
    await page.setViewportSize(DESKTOP);

    interface Rig {
      __releaseFonts: () => void;
      __releasedAt: number;
      __mover: number;
      __lastMove: number;
    }
    /** Replaces document.fonts.ready with a promise the test releases. */
    const holdFonts = (releaseAfterMs: number | null) =>
      page.evaluate((after) => {
        const w = window as unknown as Rig;
        let release = () => {};
        const held = new Promise<FontFaceSet>((resolve) => {
          release = () => resolve(document.fonts);
        });
        Object.defineProperty(document.fonts, "ready", {
          configurable: true,
          get: () => held,
        });
        w.__releaseFonts = () => {
          w.__releasedAt = performance.now();
          release();
        };
        if (after !== null) setTimeout(w.__releaseFonts, after);
      }, releaseAfterMs);
    const releaseFonts = () =>
      page.evaluate(() => (window as unknown as Rig).__releaseFonts());
    /** Moves the measured heading by 1px on every frame until stopped. */
    const startMoving = () =>
      page.evaluate(() => {
        const w = window as unknown as Rig;
        const heading = [
          ...document.querySelectorAll("main h1, main h2, main h3, main h4"),
        ].find((h) => {
          const r = h.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        }) as HTMLElement;
        let step = 0;
        const move = () => {
          step += 1;
          heading.style.translate = `${step % 2}px 0`;
          w.__lastMove = performance.now();
          w.__mover = requestAnimationFrame(move);
        };
        w.__mover = requestAnimationFrame(move);
      });
    const stopMoving = () =>
      page.evaluate(() => {
        const w = window as unknown as Rig;
        cancelAnimationFrame(w.__mover);
        return w.__lastMove;
      });
    /** Some frames of page time, so a wait that should be pending is. */
    const frames = (n: number) =>
      page.evaluate(async (count) => {
        for (let i = 0; i < count; i += 1) {
          await new Promise((r) => requestAnimationFrame(r));
        }
      }, n);
    const rejection = async (deadline: number) => {
      const started = Date.now();
      const message = await waitForStableGeometry(page, false, deadline).then(
        () => "resolved",
        (e: unknown) => (e instanceof Error ? e.message : String(e))
      );
      return { message, elapsed: Date.now() - started };
    };

    // Pending while fonts load, though the boxes are still; settles after.
    await openStill(page, "/", false);
    await holdFonts(null);
    const afterFonts = waitForStableGeometry(page, false, 20_000);
    await frames(20);
    await releaseFonts();
    const fontsSettled = await afterFonts;
    const releasedAt = await page.evaluate(
      () => (window as unknown as Rig).__releasedAt
    );
    expect(fontsSettled, "settles only after fonts are ready").toBeGreaterThan(
      releasedAt
    );

    // Pending while the heading moves every frame; each move restarts the
    // count, so it settles only after the last move.
    await openStill(page, "/", false);
    await startMoving();
    const afterMoves = waitForStableGeometry(page, false, 20_000);
    await frames(20);
    const lastMove = await stopMoving();
    expect(
      await afterMoves,
      "settles only after the last move"
    ).toBeGreaterThan(lastMove);

    // A controlled deadline: each way of never settling rejects at it.
    const deadline = 1_500;
    await openStill(page, "/", false);
    await holdFonts(null);
    const fonts = await rejection(deadline);
    expect(fonts.message).toContain(
      `geometry not ready after ${deadline}ms: fonts still loading`
    );
    expect(fonts.elapsed).toBeGreaterThanOrEqual(deadline - 20);

    await openStill(page, "/", false);
    await page.evaluate(() =>
      document
        .querySelectorAll('[data-board-section="chrome/footer"] p')
        .forEach((p) => p.remove())
    );
    const missing = await rejection(deadline);
    expect(missing.message).toContain(
      `geometry not ready after ${deadline}ms: missing: footer`
    );
    expect(missing.elapsed).toBeGreaterThanOrEqual(deadline - 20);

    await openStill(page, "/", false);
    await startMoving();
    const moving = await rejection(deadline);
    expect(moving.message).toContain(
      `geometry not ready after ${deadline}ms: still moving`
    );
    expect(moving.elapsed).toBeGreaterThanOrEqual(deadline - 20);
    await stopMoving();

    // One deadline from the start covers fonts and sampling together: fonts
    // that take 1s leave only the rest of the deadline for the boxes.
    await openStill(page, "/", false);
    await holdFonts(1_000);
    await startMoving();
    const both = await rejection(deadline);
    expect(both.message).toContain(
      `geometry not ready after ${deadline}ms: still moving`
    );
    expect(both.elapsed).toBeGreaterThanOrEqual(deadline - 20);
    expect(both.elapsed, "no second deadline after fonts").toBeLessThan(
      1_000 + deadline
    );
    await stopMoving();
  });

  test("left-edge assertions match the base", async ({}, testInfo) => {
    chromiumOnly(testInfo.project.name);

    // The comparison ignores layout and catches a changed tolerance.
    const one = [
      'test("t", () => {',
      "  expect(Math.abs(a - b), `${at}: x`).toBeLessThanOrEqual(1);",
      "});",
    ].join("\n");
    const rewrapped = [
      'test("t", () => {',
      "  expect(",
      "    Math.abs(a - b),",
      "    `${at}: x`,",
      "  ).toBeLessThanOrEqual(1);",
      "});",
    ].join("\n");
    expect(assertionsOf(rewrapped, "t")).toEqual(assertionsOf(one, "t"));
    expect(assertionsOf(one.replace("(1)", "(2)"), "t")).not.toEqual(
      assertionsOf(one, "t")
    );

    const base = assertionsOf(
      git(["show", `${LEFT_EDGE_BASE}:${SPEC_FILE}`]),
      "one left edge"
    );
    expect(base).toHaveLength(3);
    expect(
      assertionsOf(
        readFileSync(path.join(ROOT, SPEC_FILE), "utf8"),
        "one left edge"
      )
    ).toEqual(base);
  });

  test("left-edge readiness changes stay within scope", async ({}, testInfo) => {
    chromiumOnly(testInfo.project.name);
    test.skip(
      !process.env.LEFT_EDGE_SCOPE_AUDIT,
      "set LEFT_EDGE_SCOPE_AUDIT=1 to judge STU-886's own patch"
    );
    const head = git(["rev-parse", "HEAD"]).trim();
    testInfo.annotations.push({ type: "audited commit", description: head });
    // The spec under test is the checked-out commit's, and it is the only
    // file the patch changes.
    expect(git(["diff", "--name-only", "HEAD", "--", SPEC_FILE])).toBe("");
    expect(
      git(["diff", "--name-only", LEFT_EDGE_BASE, head])
        .split("\n")
        .filter(Boolean)
    ).toEqual([SPEC_FILE]);

    const baseSource = git(["show", `${LEFT_EDGE_BASE}:${SPEC_FILE}`]);
    const headSource = git(["show", `${head}:${SPEC_FILE}`]);
    const base = parseSpec(baseSource);
    const mine = parseSpec(headSource);
    const stmt = (code: string) => {
      const sf = parseSpec(code);
      return shape(sf.statements[0], sf);
    };

    // "one left edge": the same test, routes and viewports, with the
    // networkidle navigation swapped for openStill and the three assertions
    // for the shared check that holds them.
    const [baseTest] = testCalls(base, "one left edge");
    const [headTest] = testCalls(mine, "one left edge");
    const innerLoop = (sf: ts.SourceFile) => {
      const outer = testBody(sf, "one left edge").statements.find(
        ts.isForOfStatement
      );
      const outerBody = outer?.statement;
      const inner =
        outerBody && ts.isBlock(outerBody)
          ? outerBody.statements.find(ts.isForOfStatement)
          : undefined;
      if (!inner || !ts.isBlock(inner.statement)) {
        throw new Error("one left edge: no route and viewport loops");
      }
      return inner.statement;
    };
    const baseInner = innerLoop(base);
    const navigation = stmt("await open(page, route);");
    const swapped: string[] = [];
    let checkPlaced = false;
    for (const s of baseInner.statements) {
      if (shape(s, base) === navigation) {
        swapped.push(stmt("await openStill(page, route, viewport === PHONE);"));
      } else if (ts.isExpressionStatement(s) && isAssertion(s.expression)) {
        if (!checkPlaced) swapped.push(stmt("expectOneLeftEdge(edges, at);"));
        checkPlaced = true;
      } else {
        swapped.push(shape(s, base));
      }
    }
    expect(swapped, "base navigates with open()").toContain(
      stmt("await openStill(page, route, viewport === PHONE);")
    );
    const expectedTest = shape(baseTest, base).replace(
      shape(baseInner, base),
      `{ ${swapped.join(" ")} }`
    );
    expect(shape(headTest, mine)).toBe(expectedTest);
    expect(assertionsOf(headSource, "one left edge")).toEqual(
      assertionsOf(baseSource, "one left edge")
    );

    // Its navigation awaits the geometry wait after loading, never
    // networkidle, and that wait is the one the geometry test exercises.
    const declared = (sf: ts.SourceFile, name: string) =>
      sf.statements.find(
        (s): s is ts.FunctionDeclaration =>
          ts.isFunctionDeclaration(s) && s.name?.text === name
      );
    const openStillBody = declared(mine, "openStill")?.body;
    if (!openStillBody) throw new Error("no openStill");
    const steps = openStillBody.statements.map((s) => shape(s, mine));
    const loads = steps.indexOf(
      stmt("const response = await page.goto(route);")
    );
    const waits = steps.indexOf(
      stmt("await waitForStableGeometry(page, phone);")
    );
    expect(loads).toBeGreaterThanOrEqual(0);
    expect(waits).toBeGreaterThan(loads);
    for (const name of ["openStill", "waitForStableGeometry"]) {
      const text = declared(mine, name)?.getText(mine) ?? "";
      expect(text, name).not.toMatch(/networkidle|waitForLoadState/);
    }
    expect(
      testBody(
        mine,
        "the geometry wait only returns once the header, heading and footer boxes hold still for two frames"
      ).getText(mine),
      "the geometry test exercises the same wait"
    ).toContain("waitForStableGeometry(");

    // Everything else in the base is still there, unchanged: open() for
    // other callers, leftEdges' targets, the viewports and every other test.
    const holder = (sf: ts.SourceFile) =>
      sf.statements.find((s) => testCalls(s, "one left edge").length > 0);
    const baseHolder = holder(base)!;
    const headHolder = holder(mine)!;
    expect(shape(headHolder, mine)).toBe(
      shape(baseHolder, base).replace(shape(baseTest, base), expectedTest)
    );
    const rest = mine.statements.filter((s) => s !== headHolder);
    const restShapes = rest.map((s) => shape(s, mine));
    const kept = new Set<number>();
    for (const s of base.statements) {
      if (s === baseHolder) continue;
      const want = shape(s, base);
      const i = restShapes.findIndex((h, at) => h === want && !kept.has(at));
      expect(i, `kept: ${s.getText(base).slice(0, 80)}`).toBeGreaterThanOrEqual(
        0
      );
      kept.add(i);
    }

    // What is new: the readiness helpers and this ticket's checks only.
    const helpers = [
      "GEOMETRY_DEADLINE_MS",
      "waitForStableGeometry",
      "openStill",
      "expectOneLeftEdge",
      "LEFT_EDGE_BASE",
      "parseSpec",
      "shape",
      "testCalls",
      "testBody",
      "isAssertion",
      "assertionsOf",
    ];
    const checks = [
      "a planted left-edge misalignment still fails the one left edge check",
      "the geometry wait only returns once the header, heading and footer boxes hold still for two frames",
      "left-edge assertions match the base",
      "left-edge readiness changes stay within scope",
    ];
    const stray: string[] = [];
    for (const s of rest.filter((_, i) => !kept.has(i))) {
      if (ts.isFunctionDeclaration(s) && helpers.includes(s.name?.text ?? "")) {
        continue;
      }
      if (
        ts.isVariableStatement(s) &&
        s.declarationList.declarations.every(
          (d) => ts.isIdentifier(d.name) && helpers.includes(d.name.text)
        )
      ) {
        continue;
      }
      const call = ts.isExpressionStatement(s) ? s.expression : undefined;
      const fn =
        call &&
        ts.isCallExpression(call) &&
        shape(call.expression, mine) === "test . describe"
          ? call.arguments[1]
          : undefined;
      if (
        fn &&
        (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
        ts.isBlock(fn.body) &&
        fn.body.statements.every((t) => {
          const c = ts.isExpressionStatement(t) ? t.expression : undefined;
          if (!c || !ts.isCallExpression(c)) return false;
          if (shape(c.expression, mine) !== "test") return false;
          const [title] = c.arguments;
          return ts.isStringLiteral(title) && checks.includes(title.text);
        })
      ) {
        continue;
      }
      stray.push(s.getText(mine).slice(0, 80));
    }
    expect(stray).toEqual([]);
  });
});
