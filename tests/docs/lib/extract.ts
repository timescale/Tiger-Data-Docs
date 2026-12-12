// Turn a page into the ordered list of SQL steps that its test runs.
//
// remark and remark-mdx parse the page as MDX. So the fence meta comes from the code node.
// This module expands each imported partial at the place where the page uses it.
// The parser of Expressive Code reads the fence meta. Expressive Code also renders the fences.
// So the test and the page agree on what the meta says.

import { existsSync, readFileSync } from "node:fs";
import { MetaOptions } from "@expressive-code/core";
import remarkFrontmatter from "remark-frontmatter";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { relPath, resolveImport, type Problem } from "./resolve.ts";

export type StepKind = "run" | "rows" | "no-rows" | "error" | "warning" | "notice" | "skip";

export interface Step {
  file: string; // relative to the repository root
  line: number; // the first line of SQL in the fence
  kind: StepKind;
  sql: string; // with the placeholders replaced
  hidden: boolean; // true for a fence inside <TestOnly>
  error?: string; // for kind "error": text that the error message must contain
  warning?: string; // for kind "warning": text that a WARNING message must contain
  notice?: string; // for kind "notice": text that a NOTICE message must contain
  reason?: string; // for kind "skip"
  skipCloud?: string; // why the cloud target does not run this fence
}

export interface Node {
  type: string;
  name?: string | null;
  lang?: string | null;
  meta?: string | null;
  value?: string;
  children?: Node[];
  position?: { start: { line: number } };
  data?: { estree?: { body: EstreeNode[] } };
}

interface EstreeNode {
  type: string;
  source?: { value: string };
  specifiers?: { type: string; local: { name: string } }[];
}

// Meta keys that Expressive Code reads to render a fence. The test ignores them.
export const RENDER_KEYS = new Set([
  "title",
  "frame",
  "mark",
  "ins",
  "del",
  "add",
  "rem",
  "lang",
  "usediffsyntax",
  "wrap",
  "preserveindent",
  "hangingindent",
]);

const EXPECT_VALUES = new Set(["rows", "no-rows", "error", "warning", "notice"]);

// A word in angle brackets. The test replaces the upper snake case ones and reports the others.
export const PLACEHOLDER = /<([A-Za-z][A-Za-z0-9_-]*)>/g;
const UPPER_SNAKE = /^[A-Z][A-Z0-9_]*$/;

export function parse(file: string): Node {
  const processor = unified().use(remarkParse).use(remarkFrontmatter, ["yaml"]);
  if (file.endsWith(".mdx")) processor.use(remarkMdx);
  return processor.parse(readFileSync(file, "utf8")) as Node;
}

// Map each default import of an MDX file to the file it names.
export function mdxImports(
  tree: Node,
  file: string,
  root: string,
): Map<string, string> {
  const imports = new Map<string, string>();
  for (const node of tree.children ?? []) {
    if (node.type !== "mdxjsEsm") continue;
    for (const statement of node.data?.estree?.body ?? []) {
      if (statement.type !== "ImportDeclaration" || !statement.source) continue;
      const target = resolveImport(statement.source.value, file, root);
      if (!target) continue;
      for (const specifier of statement.specifiers ?? []) {
        if (specifier.type === "ImportDefaultSpecifier")
          imports.set(specifier.local.name, target);
      }
    }
  }
  return imports;
}

export type Meta = {
  kind: StepKind;
  error?: string;
  warning?: string;
  notice?: string;
  reason?: string;
  skipCloud?: string;
};

// Read the test keys from the fence meta. Report each problem, and return null when there is one.
export function readMeta(
  meta: string,
  problem: (message: string) => void,
): Meta | null {
  let notest: string | undefined;
  let expect: string | undefined;
  // The text that the message of `expect=error`, `expect=warning` or `expect=notice` contains,
  // under the key of the same name.
  const texts: Record<"error" | "warning" | "notice", string | undefined> = {
    error: undefined,
    warning: undefined,
    notice: undefined,
  };
  let skipCloud: string | undefined;
  let ok = true;
  const fail = (message: string) => {
    problem(message);
    ok = false;
  };
  for (const option of new MetaOptions(meta).list()) {
    // An option without a key is a text marker or a line range. Expressive Code renders it.
    if (!option.key) continue;
    const key = option.key.toLowerCase();
    if (RENDER_KEYS.has(key)) continue;
    // A key without a value has the kind "boolean". Treat it as an empty value.
    const value = option.kind === "string" ? String(option.value) : "";
    if (key === "notest") notest = value;
    else if (key === "expect") expect = value;
    else if (key === "error" || key === "warning" || key === "notice") texts[key] = value;
    else if (key === "skipcloud") skipCloud = value;
    else
      fail(
        `unknown fence meta "${option.key}"; the test knows notest, expect, error, warning, notice and skipCloud`,
      );
  }
  if (notest !== undefined) {
    if (!notest.trim())
      fail(
        'notest needs a reason: notest="why the test does not run this fence"',
      );
    if (expect !== undefined || Object.values(texts).some((t) => t !== undefined))
      fail("notest excludes the fence; remove expect and its text: error, warning or notice");
    if (skipCloud !== undefined)
      fail("notest excludes the fence on every target; remove skipCloud");
    return ok ? { kind: "skip", reason: notest } : null;
  }
  if (skipCloud !== undefined && !skipCloud.trim())
    fail(
      'skipCloud needs the reason, with the error: skipCloud="why Tiger Cloud cannot run this fence"',
    );
  if (expect !== undefined && !EXPECT_VALUES.has(expect)) {
    fail(`unknown expect value "${expect}"; use rows, no-rows, error, warning or notice`);
  }
  for (const [key, text] of Object.entries(texts)) {
    if (expect === key && !text)
      fail(`expect=${key} needs ${key}="text that the ${key} message contains"`);
    if (expect !== key && text !== undefined) fail(`${key} needs expect=${key}`);
  }
  if (!ok) return null;
  // The checks above leave at most the text of the expect value.
  return { kind: (expect as StepKind) ?? "run", skipCloud, ...texts };
}

// Replace the placeholders in a fence. Report a placeholder with no value, and a word in angle
// brackets that is not upper snake case: the test cannot know if it is a placeholder.
export function fill(
  sql: string,
  vars: Record<string, string>,
  problem: (offset: number, message: string) => void,
): string {
  return sql.replace(PLACEHOLDER, (match, name: string, offset: number) => {
    if (!UPPER_SNAKE.test(name)) {
      const suggestion = name.toUpperCase().replace(/-/g, "_");
      problem(
        offset,
        `${match} is not upper snake case; write it as <${suggestion}> and give it a value in test.vars`,
      );
      return match;
    }
    if (!Object.hasOwn(vars, name)) {
      problem(offset, `placeholder ${match} has no value in test.vars`);
      return match;
    }
    return vars[name];
  });
}

export function extractSteps(
  pageFile: string,
  { root, vars }: { root: string; vars: Record<string, string> },
): { steps: Step[]; problems: Problem[] } {
  const steps: Step[] = [];
  const problems: Problem[] = [];

  const visit = (file: string, stack: string[], hidden: boolean) => {
    const rel = relPath(root, file);
    let tree: Node;
    try {
      tree = parse(file);
    } catch (error) {
      const { line, message } = error as { line?: number; message: string };
      problems.push({
        file: rel,
        line: line ?? 1,
        message: `cannot parse the MDX: ${message}`,
      });
      return;
    }
    const imports = mdxImports(tree, file, root);

    const onCode = (node: Node, hidden: boolean) => {
      if (node.lang?.toLowerCase() !== "sql") return;
      const line = (node.position?.start.line ?? 0) + 1;
      const value = node.value ?? "";
      const meta = readMeta(node.meta ?? "", (message) =>
        problems.push({ file: rel, line, message }),
      );
      if (!meta) return;
      if (meta.kind === "skip") {
        steps.push({
          file: rel,
          line,
          kind: "skip",
          sql: value,
          hidden,
          reason: meta.reason,
        });
        return;
      }
      const sql = fill(value, vars, (offset, message) => {
        const lineInFence = value.slice(0, offset).split("\n").length - 1;
        problems.push({ file: rel, line: line + lineInFence, message });
      });
      steps.push({
        file: rel,
        line,
        kind: meta.kind,
        sql,
        hidden,
        error: meta.error,
        warning: meta.warning,
        notice: meta.notice,
        skipCloud: meta.skipCloud,
      });
    };

    const walk = (nodes: Node[], hidden: boolean) => {
      for (const node of nodes) {
        if (node.type === "code") {
          onCode(node, hidden);
          continue;
        }
        if (
          node.type === "mdxJsxFlowElement" ||
          node.type === "mdxJsxTextElement"
        ) {
          // The plan of the older test tool. It holds no fences, and it does not render.
          if (node.name === "TestPlan") continue;
          if (node.name === "TestOnly") {
            walk(node.children ?? [], true);
            continue;
          }
          const partial = node.name ? imports.get(node.name) : undefined;
          if (partial) {
            const line = node.position?.start.line ?? 1;
            if (!existsSync(partial)) {
              problems.push({
                file: rel,
                line,
                message: `<${node.name} /> imports ${relPath(root, partial)}, which does not exist`,
              });
            } else if (stack.includes(partial) || partial === file) {
              problems.push({
                file: rel,
                line,
                message: `<${node.name} /> includes itself`,
              });
            } else {
              visit(partial, [...stack, file], hidden);
            }
            continue;
          }
        }
        if (node.children) walk(node.children, hidden);
      }
    };

    walk(tree.children ?? [], hidden);
  };

  visit(pageFile, [], false);
  if (!steps.length && !problems.length) {
    problems.push({
      file: relPath(root, pageFile),
      line: 1,
      message: "the page opts in to tests, but it has no sql fence",
    });
  }
  return { steps, problems };
}
