// The changelog is a permanent record, so it writes product names as text.
// A {C.X} constant changes when its value changes, and so do old entries.

import { lineCounter, maskCode } from "../markdown.mjs";

export const name = "changelog-no-constants";

const CHANGELOG = "src/content/docs/get-started/news/new.mdx";

// This also finds ${C.X} in a template literal and title={C.X} in an attribute.
const CONSTANT = /\{\s*(C\.[A-Z][A-Z0-9_]*)\b/g;

export const applies = (path) => path === CHANGELOG;

export function check(text) {
  const lineOf = lineCounter(text);
  return [...maskCode(text).matchAll(CONSTANT)].map((match) => ({
    line: lineOf(match.index),
    message:
      `The changelog uses the constant ${match[1]}. ` +
      "Write the product name as text, as it was at the time of the entry (src/constants.ts has the current value).",
  }));
}
