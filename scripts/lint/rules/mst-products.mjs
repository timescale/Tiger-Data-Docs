// The "mst" product is only for the Managed Service for TimescaleDB pages,
// which are under src/content/docs/deploy/mst/.

import { parseDocument } from "yaml";
import { frontmatter, lineCounter } from "../markdown.mjs";

export const name = "mst-products";

const MST_PAGES = "src/content/docs/deploy/mst/";

export const applies = (path) =>
  /^src\/content\/.+\.mdx?$/.test(path) && !path.startsWith(MST_PAGES);

export function check(text) {
  const fm = frontmatter(text);
  if (!fm) return [];
  const products = parseDocument(fm.yaml).get("products", true);
  const mst = products?.items?.find((item) => item.value === "mst");
  if (!mst) return [];
  return [
    {
      line: lineCounter(text)(fm.start + mst.range[0]),
      message: `The product "mst" is only for pages under ${MST_PAGES}. Remove it from products, or use cloud or self_hosted.`,
    },
  ];
}
