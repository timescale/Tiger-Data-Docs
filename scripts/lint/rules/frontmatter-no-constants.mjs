// Frontmatter is plain YAML, not MDX. A {C.X} constant in it is not
// replaced, so the page shows the literal text "{C.X}".

import { frontmatter, lineCounter } from "../markdown.mjs";

export const name = "frontmatter-no-constants";

const CONSTANT = /\{\s*(C\.[A-Z][A-Z0-9_]*)\b/g;

export const applies = (path) => /^src\/content\/.+\.mdx?$/.test(path);

export function check(text) {
  const fm = frontmatter(text);
  if (!fm) return [];
  const lineOf = lineCounter(text);
  return [...fm.yaml.matchAll(CONSTANT)].map((match) => ({
    line: lineOf(fm.start + match.index),
    message:
      `Frontmatter uses the constant ${match[1]}, which YAML shows as literal text. ` +
      "Write the name out (src/constants.ts has the value).",
  }));
}
