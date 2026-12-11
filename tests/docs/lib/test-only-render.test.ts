// <TestOnly> must have no effect on the rendered page. Expressive Code adds the code styles and
// script of an MDX file to its first code block. If that block is in <TestOnly>, the block does not
// render, and all code blocks on the page lose their styles. src/plugins/remark-strip-test-only.ts
// removes <TestOnly> before the rehype stage, where Expressive Code runs.
//
// The checks on files use the markdown processor of the site, from astro.config.ts, through the MDX
// renderer of Astro. A probe goes at the end of the rehype plugins, where the Expressive Code
// integration adds itself, and records what Expressive Code gets.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { unified as markdownProcessor } from "@astrojs/markdown-remark";
import { expect, test } from "@playwright/test";
import type { AstroUserConfig } from "astro";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { tsImport } from "tsx/esm/api";
import { unified } from "unified";
import remarkStripTestOnly from "../../../src/plugins/remark-strip-test-only.ts";
import { relPath } from "./resolve.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

interface Node {
  type: string;
  name?: string | null;
  tagName?: string;
  value?: string;
  children?: Node[];
}

function isTestOnly(node: Node): boolean {
  return (
    (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") &&
    node.name === "TestOnly"
  );
}

function textOf(node: Node): string {
  return node.value ?? (node.children ?? []).map(textOf).join("");
}

// What the probe finds in one file: the first code block, and a <TestOnly> element if one is left.
interface Seen {
  testOnly: boolean;
  firstBlock?: { text: string; inTestOnly: boolean };
}

type Processor = ReturnType<typeof markdownProcessor>;
let site: Promise<Processor> | undefined;

// The markdown processor from astro.config.ts. tsx loads the config, because a package that the
// config imports ships TypeScript files, and Playwright does not compile files in node_modules.
function siteProcessor(): Promise<Processor> {
  site ??= tsImport("../../../astro.config.ts", import.meta.url).then(
    (module: { default: AstroUserConfig }) =>
      module.default.markdown!.processor as Processor,
  );
  return site;
}

async function render(file: string, text: string): Promise<Seen> {
  const { options } = await siteProcessor();
  const seen: Seen = { testOnly: false };
  const probe = () => (tree: Node) => {
    const visit = (node: Node, inTestOnly: boolean) => {
      if (isTestOnly(node)) {
        seen.testOnly = true;
        inTestOnly = true;
      }
      if (node.type === "element" && node.tagName === "pre" && !seen.firstBlock)
        seen.firstBlock = { text: textOf(node).trim(), inTestOnly };
      for (const child of node.children ?? []) visit(child, inTestOnly);
    };
    visit(tree, false);
  };
  const processor = markdownProcessor({
    ...options,
    rehypePlugins: [...options.rehypePlugins, probe],
  });
  // The Expressive Code integration turns off the syntax highlighter of Astro. Do the same here.
  const renderer = await processor.createMdxRenderer!(
    { syntaxHighlight: false },
    { optimize: false },
  );
  // Astro gives the MDX to the renderer without the frontmatter. Empty lines replace it, so the
  // line numbers in an error stay correct.
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, (match) =>
    match.replace(/[^\n]/g, ""),
  );
  await renderer.process(body, file, {});
  return seen;
}

const FIRST_FENCE_HIDDEN = `import TestOnly from "@components/TestOnly.astro";

Intro.

<TestOnly>
\`\`\`sql
SELECT 'hidden';
\`\`\`
</TestOnly>

\`\`\`sql
SELECT 'visible';
\`\`\`
`;

test("the plugin removes TestOnly blocks, also nested and inline ones, and keeps the rest", () => {
  const processor = unified()
    .use(remarkParse)
    .use(remarkMdx)
    .use(remarkStripTestOnly);
  const tree = processor.runSync(
    processor.parse(`<TestOnly>
\`\`\`sql
SELECT 'hidden 1';
\`\`\`
</TestOnly>

\`\`\`sql
SELECT 'visible 1';
\`\`\`

<NumberedList>
<NumberedItem title="Step">

\`\`\`sql
SELECT 'visible 2';
\`\`\`

<TestOnly>
\`\`\`sql expect=rows
SELECT 'hidden 2'
\`\`\`
</TestOnly>

</NumberedItem>
</NumberedList>

Text <TestOnly>hidden 3</TestOnly> more text.
`),
  ) as Node;

  const codes: string[] = [];
  const elements: string[] = [];
  const visit = (node: Node) => {
    if (node.type === "code") codes.push(node.value ?? "");
    if (node.type.startsWith("mdxJsx")) elements.push(node.name ?? "");
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree);
  expect(codes).toEqual(["SELECT 'visible 1';", "SELECT 'visible 2';"]);
  expect(elements).toEqual(["NumberedList", "NumberedItem"]);
  expect(textOf(tree)).not.toContain("hidden");
});

test("the site pipeline gives Expressive Code a visible first block when the first fence is in TestOnly", async () => {
  const seen = await render(
    join(ROOT, "src/content/docs/page.mdx"),
    FIRST_FENCE_HIDDEN,
  );
  expect(seen).toEqual({
    testOnly: false,
    firstBlock: { text: "SELECT 'visible';", inTestOnly: false },
  });
});

// Every page and partial that uses <TestOnly>. A partial compiles as its own MDX file, and
// Expressive Code adds the styles to its first block too.
const files = ["src/content/docs", "src/partials"]
  .flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".mdx"))
      .map((name) => join(ROOT, dir, name)),
  )
  .filter((file) => readFileSync(file, "utf8").includes("<TestOnly"))
  .sort();

for (const file of files) {
  const rel = relPath(ROOT, file);
  test(`${rel}: no TestOnly block gets to Expressive Code`, async () => {
    const seen = await render(file, readFileSync(file, "utf8"));
    expect(
      seen.firstBlock?.inTestOnly,
      `the first code block of ${rel} is in <TestOnly>; the page renders without code styles`,
    ).not.toBe(true);
    expect(
      seen.testOnly,
      `a <TestOnly> block of ${rel} gets to the rehype stage`,
    ).toBe(false);
  });
}
