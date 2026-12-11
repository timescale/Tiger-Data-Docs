// The "mst" product is for the Managed Service for TimescaleDB pages, which
// are under src/content/docs/deploy/mst/. Each of these pages must have it in
// products, and no other page can have it.

import { isMap, parseDocument } from "yaml";
import { frontmatter, lineCounter } from "../markdown.mjs";

export const name = "mst-products";

const MST_PAGES = "src/content/docs/deploy/mst/";

export const applies = (path) => /^src\/content\/.+\.mdx?$/.test(path);

export function check(text, path) {
  const fm = frontmatter(text);
  const doc = fm && parseDocument(fm.yaml);
  const products = isMap(doc?.contents)
    ? doc.contents.items.find((pair) => pair.key?.value === "products")
    : undefined;
  const mst = products?.value?.items?.find((item) => item.value === "mst");
  const lineOf = lineCounter(text);
  if (path.startsWith(MST_PAGES)) {
    if (mst) return [];
    return [
      {
        line: products ? lineOf(fm.start + products.key.range[0]) : 1,
        message: `A page under ${MST_PAGES} must have the product "mst". Add mst to products in the frontmatter, for example products: [mst].`,
      },
    ];
  }
  if (!mst) return [];
  return [
    {
      line: lineOf(fm.start + mst.range[0]),
      message: `The product "mst" is only for pages under ${MST_PAGES}. Remove it from products, or use cloud or self_hosted.`,
    },
  ];
}
