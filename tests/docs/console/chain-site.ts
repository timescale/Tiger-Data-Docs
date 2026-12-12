// What the strict SSL spec does with the answer of the chain builder that the page sends the
// reader to (whatsmychaincert.com), a site of a third party.
//
// - "chain": the site gave the chain file. The test goes on.
// - "site-error": the site answered, and the answer is not the chain: it says that it cannot build
//   the chain, or it shows a page where the reader expects a file. Then the page no longer works
//   for a reader, so the test fails.
// - "no-answer": no answer in time, a network error, too many requests (HTTP 429) or an error of
//   the site itself (HTTP 5xx). The site can be slow or away for a while, so the test tries once
//   more, and then skips the steps after the site, with the reason.

export type ChainDecision = "chain" | "site-error" | "no-answer";

export interface ChainAnswer {
  // The HTTP status of the answer, or undefined when no answer came.
  status?: number;
  contentType?: string;
}

// The type of the chain file, as the site sends it.
const CHAIN_TYPES = [
  "application/pem-certificate-chain",
  "application/x-pem-file",
];

export function chainDecision(answer: ChainAnswer): ChainDecision {
  const { status, contentType = "" } = answer;
  if (status === undefined || status === 429 || status >= 500)
    return "no-answer";
  if (
    status === 200 &&
    CHAIN_TYPES.some((type) => contentType.toLowerCase().startsWith(type))
  )
    return "chain";
  return "site-error";
}

// The first line of the text of an error of the site, short, with the host of the service hidden:
// the site can name the certificate, and the host holds the ID of the project.
export function siteMessage(text: string, host: string): string {
  const first = text.trim().split("\n")[0] ?? "";
  return (host ? first.split(host).join("<host>") : first).slice(0, 200);
}
