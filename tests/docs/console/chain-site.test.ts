import { expect, test } from "@playwright/test";
import { chainDecision, siteMessage } from "./chain-site.ts";

test("a chain file is a chain", () => {
  // The answer that the site gave for the bundles of AWS and Azure.
  expect(
    chainDecision({
      status: 200,
      contentType: "application/pem-certificate-chain",
    }),
  ).toBe("chain");
  expect(
    chainDecision({ status: 200, contentType: "application/x-pem-file" }),
  ).toBe("chain");
});

test("an answer of the site that is not the chain fails the test", () => {
  // The site says that it cannot read or build the chain.
  expect(
    chainDecision({ status: 400, contentType: "text/plain; charset=utf-8" }),
  ).toBe("site-error");
  expect(chainDecision({ status: 404, contentType: "text/html" })).toBe(
    "site-error",
  );
  // A page where the reader expects a file.
  expect(chainDecision({ status: 200, contentType: "text/html" })).toBe(
    "site-error",
  );
});

test("no answer, too many requests, or an error of the site itself is no answer", () => {
  expect(chainDecision({})).toBe("no-answer");
  expect(chainDecision({ status: 429, contentType: "text/plain" })).toBe(
    "no-answer",
  );
  expect(chainDecision({ status: 502 })).toBe("no-answer");
  expect(chainDecision({ status: 503, contentType: "text/html" })).toBe(
    "no-answer",
  );
});

test("the message of the site is one short line, with no host", () => {
  expect(
    siteMessage(
      "Certificate is invalid: PEM is malformed\nmore text",
      "abc.tsdb.example",
    ),
  ).toBe("Certificate is invalid: PEM is malformed");
  expect(
    siteMessage("No chain for abc.tsdb.example found", "abc.tsdb.example"),
  ).toBe("No chain for <host> found");
  expect(siteMessage("x".repeat(500), "")).toHaveLength(200);
});
