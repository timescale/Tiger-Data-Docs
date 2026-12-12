// The procedures of a page: the step lists that tell a reader what to do in order. A Console spec
// must say, for each procedure of the page that it binds, that it covers it or why it skips it
// (bindPage in labels.ts). So a procedure that no test runs cannot go unnoticed.
//
// A procedure is a `NumberedList`: house style writes each procedure with it. An ordered list in
// markdown is not one: the pages use it for overviews and lists of factors. The name of a
// procedure is the text of the heading above it, as a reader sees it, and the label of each tab
// that holds it when the heading is outside the tab: "Manage forks > Tiger CLI". A procedure
// before the first heading has the title of its first step as its name. The procedures of a partial that the page renders count too, under
// the heading that they follow. A step list inside a procedure is a part of that procedure.

import { existsSync } from "node:fs";
import * as C from "../../../src/constants.ts";
import { mdxImports, parse, type Node } from "./extract.ts";
import { relPath } from "./resolve.ts";

export interface Procedure {
  name: string;
  file: string; // the file that holds the list, relative to the root
  line: number;
}

type JsxNode = Node & { attributes?: { name?: string; value?: unknown }[] };

const CONSTANTS = Object.fromEntries(
  Object.entries(C).filter(([, value]) => typeof value === "string"),
) as Record<string, string>;

// `C.NAME`, `{C.NAME}` and `${C.NAME}` become the value of the constant, as the site renders them.
function resolveConstants(text: string): string {
  return text
    .replace(
      /\$\{C\.(\w+)\}|\{C\.(\w+)\}/g,
      (all, a, b) => CONSTANTS[a ?? b] ?? all,
    )
    .replace(/^C\.(\w+)$/, (all, name) => CONSTANTS[name] ?? all);
}

// The text of a heading as a reader sees it.
function headingText(node: Node): string {
  const text = (n: Node): string => {
    if (n.type === "text" || n.type === "inlineCode") return n.value ?? "";
    if (n.type === "mdxTextExpression")
      return resolveConstants((n.value ?? "").trim());
    return (n.children ?? []).map(text).join("");
  };
  return text(node).replace(/\s+/g, " ").trim();
}

// The label of a tab: a string, or an expression such as {C.CONSOLE} or a template literal.
function tabLabel(node: JsxNode): string {
  const label = node.attributes?.find(
    (a) => a.name === "label" || a.name === "title",
  )?.value;
  if (typeof label === "string") return label;
  if (label && typeof label === "object" && "value" in label) {
    const source = String((label as { value: unknown }).value).trim();
    return resolveConstants(source.replace(/^`|`$/g, ""));
  }
  return "";
}

// The title of the first step of a `NumberedList`, as a reader sees it.
function firstStep(list: Node): string {
  const item = (list.children ?? []).find(
    (n) => n.type === "mdxJsxFlowElement" && n.name === "NumberedItem",
  ) as JsxNode | undefined;
  const title = item?.attributes?.find((a) => a.name === "title")?.value;
  const source =
    typeof title === "string"
      ? title
      : title && typeof title === "object" && "value" in title
        ? String((title as { value: unknown }).value)
            .trim()
            .replace(/^`|`$/g, "")
        : "";
  return resolveConstants(source)
    .replace(/\\?`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function findProcedures(pageFile: string, root: string): Procedure[] {
  const found: Procedure[] = [];
  let heading = "";
  // The open tabs, each with the heading that was current when it opened. A tab names the
  // procedure only when the heading is outside the tab.
  const tabs: { label: string; heading: string }[] = [];
  const add = (node: Node, file: string) =>
    found.push({
      name: [
        heading || firstStep(node),
        ...tabs
          .filter((tab) => tab.heading === heading)
          .map((tab) => tab.label),
      ].join(" > "),
      file: relPath(root, file),
      line: node.position?.start.line ?? 0,
    });
  const visit = (file: string, stack: string[]) => {
    const tree = parse(file);
    const imports = mdxImports(tree, file, root);
    const walk = (nodes: Node[]) => {
      for (const node of nodes) {
        if (node.type === "heading") {
          heading = headingText(node);
          continue;
        }
        if (node.type !== "mdxJsxFlowElement") {
          if (node.children) walk(node.children);
          continue;
        }
        if (node.name === "TestPlan" || node.name === "TestOnly") continue;
        if (node.name === "NumberedList") {
          add(node, file);
          continue;
        }
        // Two tab components: TabItem of Starlight, with a label, and Tab, with a title.
        if (node.name === "TabItem" || node.name === "Tab") {
          tabs.push({ label: tabLabel(node as JsxNode), heading });
          walk(node.children ?? []);
          tabs.pop();
          continue;
        }
        const partial = node.name ? imports.get(node.name) : undefined;
        if (partial && existsSync(partial) && !stack.includes(partial)) {
          visit(partial, [...stack, partial]);
          continue;
        }
        walk(node.children ?? []);
      }
    };
    walk(tree.children ?? []);
  };
  visit(pageFile, [pageFile]);
  return found;
}
