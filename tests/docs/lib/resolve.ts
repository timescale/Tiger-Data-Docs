// Find the pages that opt in to the tests, and resolve the partials that a page imports.
//
// The import resolution follows doc-tester's lib/resolve-page.mjs: a page imports a partial with a
// relative path or with the `@partials/` alias from tsconfig.json. An import that does not resolve
// to a file is reported. It is never skipped.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";

export interface Problem {
  file: string; // relative to the repository root
  line: number;
  message: string;
}

export interface TestPage {
  file: string; // absolute path
  rel: string; // relative to the repository root, with forward slashes
  vars: Record<string, string>;
  products: string[]; // from the `products` frontmatter
  skipCloud?: string; // why the cloud target does not run the page
  machine?: string; // the machine that the shell fences run on (lib/machines.ts)
  variants?: Variant[]; // one test for each, when the page has tabs
  problems: Problem[];
}

// A variant of a page with tabs: the tabs that it takes, and the machine that it runs on, or the
// reason why the test does not run it.
export interface Variant {
  name: string; // the key in the frontmatter, for example "Linux > Ubuntu"
  tabs: string[]; // the labels of the tabs, for example ["Linux", "Ubuntu"]
  machine?: string;
  skip?: string;
}

const CONTENT = join("src", "content", "docs");
const PLACEHOLDER_NAME = /^[A-Z][A-Z0-9_]*$/;
const MACHINE_NAME = /^[a-z][a-z0-9-]*$/;

export function relPath(root: string, file: string): string {
  return relative(root, file).split(sep).join("/");
}

// The YAML between the two `---` lines at the top of the file, or undefined.
export function readFrontmatter(text: string): unknown {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  return match ? parseYaml(match[1]) : undefined;
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return /\.mdx?$/.test(entry.name) ? [path] : [];
  });
}

// Every page with a `test:` key in its frontmatter, sorted by path.
export function findTestPages(root: string): TestPage[] {
  const pages: TestPage[] = [];
  for (const file of walk(join(root, CONTENT)).sort()) {
    const text = readFileSync(file, "utf8");
    // A fast check first: most pages have no `test:` line, and YAML parsing costs more.
    if (!/^test:/m.test(text)) continue;
    const frontmatter = readFrontmatter(text) as
      Record<string, unknown> | undefined;
    if (!frontmatter || !("test" in frontmatter)) continue;
    const rel = relPath(root, file);
    const products = Array.isArray(frontmatter.products)
      ? frontmatter.products.map(String)
      : [];
    pages.push({
      file,
      rel,
      products,
      ...readTestBlock(frontmatter.test, rel),
    });
  }
  return pages;
}

// Why the cloud target skips the page, or undefined when it runs the page.
export function cloudSkipReason(page: TestPage): string | undefined {
  if (!page.products.includes("cloud"))
    return "the page is not for Tiger Cloud: its products do not include cloud";
  return page.skipCloud;
}

// The same rules as the `test` schema in src/content.config.ts. The build applies that schema.
// The test runs outside the build, so it applies the rules again here.
export function readTestBlock(
  block: unknown,
  rel: string,
): {
  vars: Record<string, string>;
  skipCloud?: string;
  machine?: string;
  variants?: Variant[];
  problems: Problem[];
} {
  const problems: Problem[] = [];
  const vars: Record<string, string> = {};
  let skipCloud: string | undefined;
  let machine: string | undefined;
  let variants: Variant[] | undefined;
  const problem = (message: string) =>
    problems.push({ file: rel, line: 1, message });
  if (block === null || typeof block !== "object" || Array.isArray(block)) {
    problem("frontmatter `test` must be an object, for example `test: {}`");
    return { vars, problems };
  }
  for (const [key, value] of Object.entries(block)) {
    if (key === "skipCloud") {
      if (typeof value !== "string" || !value.trim())
        problem("frontmatter `test.skipCloud` must be the reason, as text");
      else skipCloud = value;
      continue;
    }
    if (key === "machine") {
      if (typeof value !== "string" || !MACHINE_NAME.test(value))
        problem("frontmatter `test.machine` must be the name of a machine");
      else machine = value;
      continue;
    }
    if (key === "variants") {
      variants = readVariants(value, problem);
      continue;
    }
    if (key !== "vars") {
      problem(`frontmatter \`test\` has an unknown key "${key}"`);
      continue;
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      problem("frontmatter `test.vars` must be a map of names to strings");
      continue;
    }
    for (const [name, v] of Object.entries(value)) {
      if (!PLACEHOLDER_NAME.test(name))
        problem(`test.vars name "${name}" is not upper snake case`);
      else if (typeof v !== "string")
        problem(`test.vars.${name} must be a string; put quotes around it`);
      else vars[name] = v;
    }
  }
  if (machine && variants)
    problem("frontmatter `test` takes `machine` or `variants`, not both");
  return { vars, skipCloud, machine, variants, problems };
}

// Each key is a path of tab labels, joined with " > ". Each value is the name of a machine, or
// `{ skip: reason }`.
function readVariants(
  value: unknown,
  problem: (message: string) => void,
): Variant[] {
  const variants: Variant[] = [];
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    problem(
      "frontmatter `test.variants` must map tab paths to machines, for example `Linux > Ubuntu: ubuntu`",
    );
    return variants;
  }
  for (const [name, target] of Object.entries(value)) {
    const tabs = name.split(">").map((label) => label.trim());
    if (tabs.some((label) => !label)) {
      problem(`test.variants key "${name}" has an empty tab label`);
      continue;
    }
    if (typeof target === "string" && MACHINE_NAME.test(target)) {
      variants.push({ name, tabs, machine: target });
      continue;
    }
    const skip =
      target !== null && typeof target === "object" && !Array.isArray(target)
        ? (target as Record<string, unknown>)
        : undefined;
    if (
      skip &&
      Object.keys(skip).length === 1 &&
      typeof skip.skip === "string" &&
      skip.skip.trim()
    ) {
      variants.push({ name, tabs, skip: skip.skip });
      continue;
    }
    problem(
      `test.variants."${name}" must be the name of a machine, or { skip: "the reason" }`,
    );
  }
  if (!variants.length) problem("frontmatter `test.variants` is empty");
  return variants;
}

// The file that an MDX import names, or null when the import is not an MDX file. The caller
// reports a path that does not exist.
export function resolveImport(
  source: string,
  fromFile: string,
  root: string,
): string | null {
  if (!/\.mdx?$/.test(source)) return null;
  if (source.startsWith("@partials/"))
    return join(root, "src", "partials", source.slice("@partials/".length));
  return resolve(dirname(fromFile), source);
}
