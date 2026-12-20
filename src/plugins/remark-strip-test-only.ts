/**
 * Removes each `<TestOnly>` element from the MDX tree, so its content never renders.
 *
 * `<TestOnly>` holds the hidden fixtures and assertions of the docs tests (see tests/docs/README.md).
 * Expressive Code adds its stylesheet and script to the first code block of each MDX file. If that
 * block is in `<TestOnly>`, the block does not render, and all code blocks on the page lose their
 * styles. This plugin runs in the remark stage. Expressive Code is a rehype plugin, and all remark
 * plugins run before the rehype plugins, so Expressive Code never sees these blocks.
 *
 * The docs tests do not use this plugin. They read the fences from the MDX source.
 */
import type { Root } from "mdast";

interface Node {
  type: string;
  name?: string | null;
  children?: Node[];
}

function isTestOnly(node: Node): boolean {
  return (
    (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") &&
    node.name === "TestOnly"
  );
}

function strip(node: Node): void {
  if (!node.children) return;
  node.children = node.children.filter((child) => !isTestOnly(child));
  for (const child of node.children) strip(child);
}

export default function remarkStripTestOnly() {
  return (tree: Root) => {
    strip(tree as Node);
  };
}
