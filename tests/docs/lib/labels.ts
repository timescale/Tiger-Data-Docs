// Bind a Console spec (tests/docs/console/) to the page that it covers. windows.spec.ts uses the
// same checks (lib/windows.ts).
//
// House style puts the name of each Console control in code font, so the code-font text of a page
// is the list of controls that the page tells a reader to use. A spec gets each label that it uses
// from bindPage(rel).label("Text"). When the page does not show that exact text in code font,
// label() throws while Playwright loads the spec, before a browser starts. So when the page renames
// a control, the spec fails until it uses the new name. When the Console renames a control, the
// locator fails. bindPage also checks that the spec covers or skips each procedure of the page
// (procedures.ts), so a procedure that no test runs fails the spec as it loads.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "@playwright/test";
import { mdxImports, parse, type Node } from "./extract.ts";
import { findProcedures, type Procedure } from "./procedures.ts";
import { relPath } from "./resolve.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

// A JSX element with its attributes. A text attribute has a string value.
type JsxNode = Node & { attributes?: { name?: string; value?: unknown }[] };

// A statement on one line, as Console and the shell of the test take it: each run of white space
// is one space, and a backslash at the end of a line, which continues a shell command, goes.
const oneLine = (text: string) =>
  text
    .replace(/\\\r?\n/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// The text in code font on the page and in the partials that it renders: the spans, and the code
// fences on one line each. <TestOnly> renders nothing, so its text does not count.
function collect(
  pageFile: string,
  root: string,
): { spans: Set<string>; fences: Set<string> } {
  const spans = new Set<string>();
  const fences = new Set<string>();
  const visit = (file: string, stack: string[]) => {
    let tree: Node;
    try {
      tree = parse(file);
    } catch (error) {
      throw new Error(
        `cannot parse ${relPath(root, file)}: ${(error as Error).message}`,
      );
    }
    const imports = mdxImports(tree, file, root);
    const walk = (nodes: Node[]) => {
      for (const node of nodes) {
        if (node.type === "inlineCode") {
          spans.add(node.value ?? "");
          continue;
        }
        if (node.type === "code") {
          fences.add(oneLine(node.value ?? ""));
          continue;
        }
        if (
          node.type === "mdxJsxFlowElement" ||
          node.type === "mdxJsxTextElement"
        ) {
          if (node.name === "TestOnly") continue;
          // NumberedItem renders each backtick span of its title as code. In a text title the span
          // is `Label`. In a title in braces, a template literal, the backticks of a span are
          // escaped (\`Label\`), and the other backticks belong to the JavaScript.
          if (node.name === "NumberedItem")
            for (const attribute of (node as JsxNode).attributes ?? []) {
              if (attribute.name !== "title") continue;
              const value = attribute.value;
              if (typeof value === "string")
                for (const [, span] of value.matchAll(/`([^`]+)`/g))
                  spans.add(span);
              else if (value && typeof value === "object" && "value" in value)
                for (const [, span] of String(value.value).matchAll(
                  /\\`([^`\\]+)\\`/g,
                ))
                  spans.add(span);
            }
          const partial = node.name ? imports.get(node.name) : undefined;
          if (partial) {
            if (!existsSync(partial))
              throw new Error(
                `${relPath(root, file)}: <${node.name} /> imports ${relPath(root, partial)}, which does not exist`,
              );
            // The build reports a partial that includes itself.
            if (!stack.includes(partial)) visit(partial, [...stack, partial]);
            continue;
          }
        }
        if (node.children) walk(node.children);
      }
    };
    walk(tree.children ?? []);
  };
  visit(pageFile, [pageFile]);
  return { spans, fences };
}

// Each text in code font on the page and in the partials that it renders. A code fence does not
// count.
export function codeSpans(pageFile: string, root: string): Set<string> {
  return collect(pageFile, root).spans;
}

// The label, when the page shows it in code font. Otherwise an error that names the page and the
// spec that uses the label.
export function checkLabel(
  spans: Set<string>,
  rel: string,
  label: string,
  spec = "the Console spec",
): string {
  if (spans.has(label)) return label;
  const near = [...spans].filter(
    (span) => span.toLowerCase() === label.toLowerCase(),
  );
  throw new Error(
    [
      `${rel} does not show \`${label}\` in code font, but ${spec} uses it as a label.`,
      ...near.map((span) => `The page shows \`${span}\`.`),
      "Change the spec or the page, so that they name the control the same way.",
    ].join(" "),
  );
}

export interface BoundPage {
  rel: string;
  label(text: string): string;
  // A statement that the page shows in a code fence, on one line.
  fence(statement: string): string;
}

// test.info() throws outside a test. A label that a test body asks for is checked only when that
// test runs, and then a renamed control does not fail the spec when it loads.
function refuseInsideTest(call: string): void {
  let insideTest = true;
  try {
    test.info();
  } catch {
    insideTest = false;
  }
  if (insideTest)
    throw new Error(
      `call ${call} at the top of the spec, outside a test, so that a missing label fails the spec when it loads`,
    );
}

// The page or partial whose labels and fences a module uses, relative to the repository root. A
// helper that several specs share binds a page with it. A spec binds its page with bindPage.
export function bindLabels(rel: string, root = ROOT): BoundPage {
  const file = join(root, rel);
  if (!existsSync(file))
    throw new Error(`the Console spec covers ${rel}, which does not exist`);
  const { spans, fences } = collect(file, root);
  return {
    rel,
    label(text: string): string {
      refuseInsideTest(`label(${JSON.stringify(text)})`);
      return checkLabel(spans, rel, text);
    },
    fence(statement: string): string {
      refuseInsideTest(`fence(${JSON.stringify(statement)})`);
      const wanted = oneLine(statement);
      if (fences.has(wanted)) return wanted;
      throw new Error(
        `${rel} has no code fence with \`${wanted}\`, but the Console spec runs it. Change the spec or the page, so that they show the same statement.`,
      );
    },
  };
}

// What a spec does with each procedure of its page (procedures.ts): the procedures that its tests
// run, and the procedures that it does not run, each with the reason. A name is the name of a
// procedure, or its heading alone for each tab under that heading.
export interface Procedures {
  covers: string[];
  skips?: Record<string, string>;
}

const names = (name: string, procedure: string) =>
  procedure === name || procedure.startsWith(`${name} > `);

// What is wrong with what a spec says about the procedures of a page: one message for each problem.
export function procedureProblems(
  rel: string,
  found: Procedure[],
  declared: Procedures,
): string[] {
  const problems: string[] = [];
  const skips = Object.entries(declared.skips ?? {});
  const all = [...new Set(found.map((p) => p.name))];
  for (const name of [...declared.covers, ...skips.map(([n]) => n)])
    if (!all.some((procedure) => names(name, procedure)))
      problems.push(
        `${rel}: the spec names the procedure "${name}", which the page does not have. The procedures of the page: ${all.map((n) => `"${n}"`).join(", ")}.`,
      );
  for (const [name, reason] of skips)
    if (!reason.trim())
      problems.push(`${rel}: the spec skips "${name}" with no reason.`);
  for (const procedure of found) {
    const covered = declared.covers.some((n) => names(n, procedure.name));
    const skipped = skips.some(([n]) => names(n, procedure.name));
    if (covered && skipped)
      problems.push(
        `${rel}: the spec both covers and skips the procedure "${procedure.name}" (${procedure.file}:${procedure.line}).`,
      );
    if (!covered && !skipped)
      problems.push(
        `${rel}: no test covers or skips the procedure "${procedure.name}" (${procedure.file}:${procedure.line}). Add "${procedure.name}" to \`covers\` in the bindPage call of the spec when a test runs it, or to \`skips\` with the reason when no test can.`,
      );
  }
  return [...new Set(problems)];
}

// The page or partial that a spec covers, relative to the repository root. The spec says what it
// does with each procedure of the page, and it fails as it loads when it leaves one out, so a
// procedure that no test runs cannot go unnoticed. A spec binds its page with bindPage of
// console.ts, which also makes a skipped test of each skip, with the test of the spec.
export function bindPage(
  rel: string,
  procedures: Procedures,
  root = ROOT,
): BoundPage {
  const bound = bindLabels(rel, root);
  const problems = procedureProblems(
    rel,
    findProcedures(join(root, rel), root),
    procedures,
  );
  if (problems.length) throw new Error(problems.join("\n"));
  return bound;
}
