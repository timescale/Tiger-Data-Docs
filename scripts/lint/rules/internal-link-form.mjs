// An internal link points at the page URL: no ".mdx" extension and no
// trailing slash. The site serves URLs without a trailing slash, so a link
// with one goes through a redirect.

import { frontmatter, isContent, lineCounter, maskCode } from "../markdown.mjs";

export const name = "internal-link-form";

// Link targets in the page body:
//   [text](target)  and  ![alt](target)
//   [label]: target  (a reference definition)
//   href="target", buttonHref="target" and href={"target"}  (JSX attributes)
const BODY_LINK =
  /\]\(\s*(?:<([^>\n]*)>|([^)\s]+))|^[ \t]*\[[^\]\n]+\]:[ \t]*(\S+)|\b(?:href|[a-z]\w*Href)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(["'`])(.*?)\6\s*\})/gm;

// Link targets in the frontmatter, for example the learnMore card links.
const FRONTMATTER_LINK =
  /^[ \t]*(?:-[ \t]+)?\w*[hH]ref:[ \t]*(["']?)(.*?)\1[ \t]*$/gm;

export const applies = isContent;

function problem(target) {
  // A scheme ("https:", "mailto:"), a host ("//") or an anchor ("#") is not
  // an internal page link.
  if (target === "" || /^([a-z][a-z\d+.-]*:|\/\/|#)/i.test(target)) return null;
  const path = target.replace(/[?#].*$/, "");
  if (path.endsWith(".mdx")) {
    return `Link "${target}" ends in ".mdx". Link to the page URL without the extension, for example /section/page.`;
  }
  if (path.endsWith("/") && path !== "/") {
    return `Link "${target}" ends in "/". Remove the trailing slash: the site serves URLs without one, so this link redirects.`;
  }
  return null;
}

export function check(text) {
  const lineOf = lineCounter(text);
  const fm = frontmatter(text);
  const links = [...(fm?.yaml.matchAll(FRONTMATTER_LINK) ?? [])].map(
    (match) => ({
      offset: fm.start + match.index,
      target: match[2],
    }),
  );
  for (const match of maskCode(text).matchAll(BODY_LINK)) {
    links.push({
      offset: match.index,
      target:
        match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? match[7],
    });
  }
  return links.flatMap(({ offset, target }) => {
    const message = problem(target);
    return message ? [{ line: lineOf(offset), message }] : [];
  });
}
