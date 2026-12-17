import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { SitemapItem } from "@astrojs/sitemap";

// Stainless builds the REST reference pages from these two files.
const REST_REFERENCE_ROUTE = "reference/tiger-cloud-rest";
const REST_REFERENCE_SOURCES = ["stainless/openapi.yml", "stainless/stainless.yml"];
// Where a page, and what a page imports, can live.
const SOURCE_DIRS = ["src/content/docs", "src/partials", "stainless"];
const IMPORT_PATTERN = /^\s*import\s+[^'"]*?from\s+["']([^"']+\.mdx?)["']/gm;

/** The route of a sitemap URL ("learn/hypertables", "" for the root), or null for a foreign URL. */
export function routeFromUrl(url: string, site: string, base: string): string | null {
  const parsed = new URL(url);
  if (parsed.origin !== new URL(site).origin) return null;
  const prefix = base.replace(/\/+$/, "");
  const path = parsed.pathname.replace(/\/+$/, "");
  if (prefix && path !== prefix && !path.startsWith(`${prefix}/`)) return null;
  return path.slice(prefix.length).replace(/^\/+/, "");
}

/** The files that can hold the page of a route, relative to the repository root, in lower case. */
export function sourceCandidates(route: string): string[] {
  const folder = route ? `${route}/` : "";
  return [
    `src/content/docs/${route || "index"}.mdx`,
    `src/content/docs/${route || "index"}.md`,
    `src/content/docs/${folder}index.mdx`,
    `src/content/docs/${folder}index.md`,
  ];
}

/** The pages of the content by their path in lower case, because Starlight lower-cases the route of a page. */
export function indexPages(dates: Map<string, number>): Map<string, string> {
  const pages = new Map<string, string>();
  for (const file of dates.keys()) {
    if (file.startsWith("src/content/docs/")) pages.set(file.toLowerCase(), file);
  }
  return pages;
}

/** The MDX files that a file imports (partials and other pages), relative to the repository root. */
export function importedFiles(file: string, text: string): string[] {
  const imports: string[] = [];
  for (const match of text.matchAll(IMPORT_PATTERN)) {
    const specifier = match[1];
    if (specifier.startsWith("@partials/")) {
      imports.push(`src/partials/${specifier.slice("@partials/".length)}`);
    } else if (specifier.startsWith(".")) {
      imports.push(join(dirname(file), specifier));
    }
  }
  return imports;
}

/**
 * The date of the newest commit that changed each file of the content, in ms, or null when git
 * cannot tell: no git, or a shallow clone, where each file that no recent commit changed would
 * get the date of the oldest commit that the clone holds.
 */
export function readCommitDates(root: string): Map<string, number> | null {
  const git = (args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  try {
    if (git(["rev-parse", "--is-shallow-repository"]).trim() !== "false") return null;
    const log = git(["log", "--relative", "--format=t:%ct", "--name-only", "-z", "--", ...SOURCE_DIRS]);
    const dates = new Map<string, number>();
    let date = 0;
    // git lists the newest commit first, so the first date that a file gets is the newest.
    for (const raw of log.split("\0")) {
      const entry = raw.replace(/^\n/, "");
      if (!entry) continue;
      if (/^t:\d+$/.test(entry)) date = Number(entry.slice(2)) * 1000;
      else if (!dates.has(entry)) dates.set(entry, date);
    }
    return dates;
  } catch {
    return null;
  }
}

/**
 * The last change of a page: the newest commit of its file or of a file that it imports. Null when
 * git has no date for the file of the page itself, since the date of an import alone would be a guess.
 */
export function lastChange(
  route: string,
  dates: Map<string, number>,
  pages: Map<string, string>,
  readSource: (file: string) => string | null,
): Date | null {
  const isRest = route === REST_REFERENCE_ROUTE || route.startsWith(`${REST_REFERENCE_ROUTE}/`);
  const page = sourceCandidates(route)
    .map((candidate) => pages.get(candidate))
    .find(Boolean);
  const queue = page ? [page] : isRest ? [...REST_REFERENCE_SOURCES] : [];
  if (!queue.length || queue.some((file) => !dates.has(file))) return null;

  const seen = new Set<string>();
  let newest = 0;
  while (queue.length) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    newest = Math.max(newest, dates.get(file) ?? 0);
    const text = readSource(file);
    if (text !== null) queue.push(...importedFiles(file, text));
  }
  return newest ? new Date(newest) : null;
}

type Options = {
  /** The `site` of the Astro config. */
  site: string;
  /** The `base` of the Astro config. */
  base: string;
  /** The repository root. */
  root?: string;
};

/**
 * Create a serialize function for @astrojs/sitemap that sets lastmod to the date of the last
 * change of the page, and sets none when that date is unknown.
 */
export function createSitemapSerializer({ site, base, root = process.cwd() }: Options) {
  const readSource = (file: string): string | null => {
    const path = resolve(root, file);
    return relative(root, path).startsWith("..") || !existsSync(path) ? null : readFileSync(path, "utf8");
  };
  let dates: Map<string, number> | null | undefined;
  let pages = new Map<string, string>();

  return (item: SitemapItem): SitemapItem => {
    if (dates === undefined) {
      dates = readCommitDates(root);
      if (dates) pages = indexPages(dates);
      else console.warn("[sitemap] No full git history: the sitemap gets no lastmod.");
    }
    if (!dates) return item;
    try {
      const route = routeFromUrl(item.url, site, base);
      const date = route === null ? null : lastChange(route, dates, pages, readSource);
      if (date) return { ...item, lastmod: date.toISOString() };
    } catch (error) {
      console.warn(`[sitemap] Failed to get lastmod for ${item.url}:`, error);
    }
    return item;
  };
}
