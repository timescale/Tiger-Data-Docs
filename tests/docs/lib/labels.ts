// The names that a page shows in code font. windows.spec.ts uses them to bind the Windows path of
// the install guide to its page (lib/windows.ts).
//
// House style puts the name of each control, file and path that a reader uses in code font, so
// the code-font text of a page is the list of names that the page tells a reader to use. When the
// page does not show a name that a spec uses, checkLabel() throws before anything runs. So when
// the page renames it, the spec fails until it uses the new name.

import { existsSync } from "node:fs";
import { mdxImports, parse, type Node } from "./extract.ts";
import { relPath } from "./resolve.ts";

// The text in code font on the page and in the partials that it renders. A code fence does not
// count. <TestOnly> renders nothing, so its text does not count.
function collect(pageFile: string, root: string): Set<string> {
  const spans = new Set<string>();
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
        if (node.type === "code") continue;
        if (
          node.type === "mdxJsxFlowElement" ||
          node.type === "mdxJsxTextElement"
        ) {
          if (node.name === "TestOnly") continue;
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
  return spans;
}

// Each text in code font on the page and in the partials that it renders. A code fence does not
// count.
export function codeSpans(pageFile: string, root: string): Set<string> {
  return collect(pageFile, root);
}

// The label, when the page shows it in code font. Otherwise an error that names the page and the
// spec that uses the label.
export function checkLabel(
  spans: Set<string>,
  rel: string,
  label: string,
  spec: string,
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
