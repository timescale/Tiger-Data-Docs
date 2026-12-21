import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";

/** The URL of the HTML page that an `index.md` file of the build output is the Markdown of. */
export function canonicalUrl(file: string, site: string, base: string): string {
  const folder = file.split(sep).join("/").replace(/(^|\/)index\.md$/, "");
  const path = [base.replace(/^\/+|\/+$/g, ""), folder].filter(Boolean).join("/");
  return `${site.replace(/\/+$/, "")}${path ? `/${path}` : ""}`;
}

// A line that is only `---`, so `----` or `--- text` inside a block scalar do not end the frontmatter.
const CLOSING_FENCE = /(?:^|\r?\n)---[ \t]*(?:\r?\n|$)/;

/** Add `url:` as the first field of the frontmatter, unless the frontmatter has one. */
export function addCanonicalUrl(markdown: string, url: string): string {
  const fence = markdown.match(/^---\r?\n/);
  if (!fence) return markdown;
  const body = markdown.slice(fence[0].length);
  const close = CLOSING_FENCE.exec(body);
  if (!close || /^url:/m.test(body.slice(0, close.index))) return markdown;
  return `${fence[0]}url: ${url}${fence[0].slice(3)}${body}`;
}

/**
 * Stainless writes an `index.md` next to the HTML of each page, and its frontmatter has no URL.
 * Add the URL of the HTML page, so a reader of the Markdown knows where the page lives.
 * Must run after the Stainless integration: keep it after `stainlessDocs` in `integrations`.
 */
export function markdownCanonicalUrl({ site, base }: { site: string; base: string }): AstroIntegration {
  return {
    name: "markdown-canonical-url",
    hooks: {
      "astro:build:done": async ({ dir, logger }) => {
        const root = fileURLToPath(dir);
        const entries = await readdir(root, { recursive: true, withFileTypes: true });
        const files = entries.filter((entry) => entry.isFile() && entry.name === "index.md");
        let count = 0;
        await Promise.all(
          files.map(async (entry) => {
            const path = join(entry.parentPath, entry.name);
            const markdown = await readFile(path, "utf8");
            const updated = addCanonicalUrl(markdown, canonicalUrl(relative(root, path), site, base));
            if (updated !== markdown) {
              await writeFile(path, updated, "utf8");
              count++;
            }
          }),
        );
        logger.info(`Added the url field to ${count} of ${files.length} index.md files`);
      },
    },
  };
}
