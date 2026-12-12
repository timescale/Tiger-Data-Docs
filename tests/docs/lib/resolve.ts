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
  backgroundJobs?: boolean; // the job scheduler of the database runs (see pageDatabase in lib/db.ts)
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
  vars?: Record<string, string>; // values that replace the values of `test.vars` for this variant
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
  backgroundJobs?: boolean;
  machine?: string;
  variants?: Variant[];
  problems: Problem[];
} {
  const problems: Problem[] = [];
  const vars: Record<string, string> = {};
  let skipCloud: string | undefined;
  let backgroundJobs: boolean | undefined;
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
    if (key === "backgroundJobs") {
      if (value !== true)
        problem(
          "frontmatter `test.backgroundJobs` must be `true`; without it, the job scheduler is stopped",
        );
      else backgroundJobs = true;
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
    Object.assign(vars, readVars(value, "test.vars", problem));
  }
  if (machine && variants)
    problem("frontmatter `test` takes `machine` or `variants`, not both");
  return { vars, skipCloud, backgroundJobs, machine, variants, problems };
}

// The placeholder that the harness fills: a name that is unique to the page and to the run, for a
// role and other things outside the database of the page (testId in lib/db.ts).
export const TEST_ID = "TEST_ID";

// The values of the placeholders of a page, with <TEST_ID> filled in each value, and TEST_ID
// itself, for a fence in <TestOnly>.
export function withTestId(
  vars: Record<string, string>,
  id: string,
): Record<string, string> {
  const filled = Object.entries(vars).map(([name, value]) => [
    name,
    value.split(`<${TEST_ID}>`).join(id),
  ]);
  return { ...Object.fromEntries(filled), [TEST_ID]: id };
}

// A map of placeholder names to values. A bad entry is a problem, and the map leaves it out.
function readVars(
  value: unknown,
  where: string,
  problem: (message: string) => void,
): Record<string, string> {
  const vars: Record<string, string> = {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    problem(`frontmatter \`${where}\` must be a map of names to strings`);
    return vars;
  }
  for (const [name, v] of Object.entries(value)) {
    if (!PLACEHOLDER_NAME.test(name))
      problem(`${where} name "${name}" is not upper snake case`);
    else if (name === TEST_ID)
      problem(
        `${where}.${TEST_ID} is set by the test; use it in a value, for example ROLE_NAME: "<${TEST_ID}>_reader"`,
      );
    else if (typeof v !== "string")
      problem(`${where}.${name} must be a string; put quotes around it`);
    else vars[name] = v;
  }
  return vars;
}

// Each key is a path of tab labels, joined with " > ". Each value is the name of a machine,
// `{ machine: name, vars: { NAME: value } }` for a variant that needs other values for some
// placeholders, or `{ skip: reason }`.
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
    const object =
      target !== null && typeof target === "object" && !Array.isArray(target)
        ? (target as Record<string, unknown>)
        : undefined;
    const keys = object ? Object.keys(object).sort().join(",") : "";
    if (keys === "skip" && typeof object!.skip === "string" && object!.skip.trim()) {
      variants.push({ name, tabs, skip: object!.skip });
      continue;
    }
    if (
      (keys === "machine" || keys === "machine,vars") &&
      typeof object!.machine === "string" &&
      MACHINE_NAME.test(object!.machine)
    ) {
      const vars =
        "vars" in object!
          ? readVars(object!.vars, `test.variants."${name}".vars`, problem)
          : undefined;
      variants.push({ name, tabs, machine: object!.machine, vars });
      continue;
    }
    problem(
      `test.variants."${name}" must be the name of a machine, { machine: name, vars: { NAME: value } }, or { skip: "the reason" }`,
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
