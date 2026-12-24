// The page is a partial. The strict SSL pages for AWS and Azure render it.
//
// What the test proves: psql connects with sslmode=verify-full against the trust store of the
// system; the page's openssl command writes the certificate bundle; whatsmychaincert.com makes the
// full chain from it; psql connects with sslmode=verify-full against that chain; the issuer is
// Google Trust Services; the connection uses SSL. It uses the run's service,
// the page's commands, and the terminal of a reader.
//
// Each procedure, or part of one, that no test runs is a named skip with its reason: in the
// bindPage call, and at the end of this file.

import type { Page } from "@playwright/test";
import {
  type ChainDecision,
  chainDecision,
  siteMessage,
} from "./chain-site.ts";
import { bindPage, escapeRegExp, expect, test, typeSecret } from "./console.ts";
import { connection, databasePassword } from "./service.ts";
import { ConsoleTerminal } from "./terminal.ts";

const doc = bindPage("src/partials/_security-strict-ssl.mdx", {
  covers: ["Connect to your database with a stricter SSL mode"],
});
const VERIFY_SYSTEM = doc.fence(
  'psql "postgres://tsdbadmin@<HOST>:<PORT>/tsdb?sslmode=verify-full&sslrootcert=system"',
);
const GET_BUNDLE =
  doc.fence(`openssl s_client -showcerts -partial_chain -starttls postgres \\
             -connect <HOST>:<PORT> < /dev/null 2>/dev/null | \\
             awk '/BEGIN CERTIFICATE/,/END CERTIFICATE/{ print }' > bundle.crt`);
const BUNDLE = doc.label("bundle.crt");
const INCLUDE_ROOT = doc.label("Include Root Certificate");
const GENERATE_CHAIN = doc.label("Generate Chain");
const ROOT_CRT = doc.label("~/.postgresql/root.crt");
const VERIFY_FULL = doc.fence(
  'psql "postgres://tsdbadmin@<HOST>:<PORT>/tsdb?sslmode=verify-full"',
);
const ISSUER = doc.fence(
  "openssl s_client -starttls postgres -connect <HOST>:<PORT> < /dev/null 2>/dev/null | openssl x509 -noout -issuer",
);

// The chain builder that the page names, a site of a third party (chain-site.ts). From the
// computer of the test, it gave the chain in under one second for the bundles of AWS and Azure.
// The test waits 60 seconds for its answer, about 100 times that, and tries a second time 30
// seconds after a first try that got no answer.
const SITE = "https://whatsmychaincert.com/";
const GENERATE = "https://web.api.sslmate.com/whatsmychaincert/generate";
const SITE_LIMIT = 60_000;
const SECOND_TRY_AFTER = 30_000;

// A pause before the second try, for a site of a third party. It waits for no state of a page.
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// One try: open the site, paste the bundle, check `Include Root Certificate`, click `Generate
// Chain`, and read the answer of the site. The detail is the HTTP status, and for an error of the
// site its first line, with the host hidden.
async function askSite(
  site: Page,
  bundle: string,
  host: string,
): Promise<{ decision: ChainDecision; detail: string; chain?: string }> {
  await site.goto(SITE);
  // The box of the page: the form that takes a pasted certificate.
  const form = site.locator("form").filter({
    has: site.getByRole("textbox", { name: /^Paste your certificate/ }),
  });
  // The bundle holds the host of the service, which holds the ID of the project.
  await typeSecret(form.getByRole("textbox"), bundle);
  await form
    .getByRole("checkbox", {
      name: new RegExp(`^${escapeRegExp(INCLUDE_ROOT)}`),
    })
    .check();
  const answer = site
    .waitForResponse(
      (r) => r.url().startsWith(GENERATE) && r.request().method() === "POST",
      { timeout: SITE_LIMIT },
    )
    .catch(() => undefined);
  const file = site
    .waitForEvent("download", { timeout: SITE_LIMIT })
    .catch(() => undefined);
  await form.getByRole("button", { name: GENERATE_CHAIN, exact: true }).click();
  const response = await answer;
  const decision = chainDecision(
    response
      ? {
          status: response.status(),
          contentType: response.headers()["content-type"],
        }
      : {},
  );
  const status = response
    ? `HTTP ${response.status()}`
    : `no answer in ${SITE_LIMIT / 1000} seconds`;
  if (decision === "site-error")
    return {
      decision,
      detail: `${status}: ${siteMessage(await response!.text().catch(() => ""), host)}`,
    };
  if (decision === "no-answer") return { decision, detail: status };
  const download = await file;
  if (!download)
    return {
      decision: "no-answer",
      detail: `${status}, but the browser got no file`,
    };
  const parts: Buffer[] = [];
  for await (const part of await download.createReadStream())
    parts.push(part as Buffer);
  return {
    decision,
    detail: status,
    chain: Buffer.concat(parts).toString("utf8"),
  };
}

test("connect with verify-full, with the system trust store and with a chain file", async ({
  page,
  service,
}) => {
  test.setTimeout(300_000);
  const { host, port } = await connection(service);
  const fill = (text: string) =>
    text.replaceAll("<HOST>", host).replaceAll("<PORT>", String(port));
  // psql reads the password from PGPASSWORD, so no command line holds it.
  const terminal = await ConsoleTerminal.open(
    {
      PGPASSWORD: databasePassword(),
      DOCS_TEST_VERIFY_URL: `postgres://tsdbadmin@${host}:${port}/tsdb?sslmode=verify-full`,
    },
    [host],
  );
  try {
    // libpq 16 or later: verify-full against the trust store of the system.
    await terminal.step((session) => session.shell(fill(VERIFY_SYSTEM), []));
    await terminal.step((session) => session.quitPsql());

    // Older clients: the bundle, the full chain from whatsmychaincert.com, then verify-full.
    await terminal.step((session) => session.shell(fill(GET_BUNDLE), []));
    const bundle = await terminal.exec(`cat ${BUNDLE}`);
    expect(bundle.stdout, "the bundle holds a certificate").toContain(
      "BEGIN CERTIFICATE",
    );

    // The site gives the chain. A site that says that it cannot build the chain fails the test: the
    // page no longer works for a reader. A site that does not answer twice skips the rest.
    const site = await page.context().newPage();
    let result: Awaited<ReturnType<typeof askSite>>;
    try {
      result = await askSite(site, bundle.stdout, host);
      if (result.decision === "no-answer") {
        console.log(
          `whatsmychaincert.com gave no chain (${result.detail}). The test tries again in ${SECOND_TRY_AFTER / 1000} seconds.`,
        );
        await pause(SECOND_TRY_AFTER);
        result = await askSite(site, bundle.stdout, host);
      }
    } finally {
      await site.close();
    }
    if (result.decision === "site-error")
      throw new Error(
        `whatsmychaincert.com did not give the chain: ${result.detail}`,
      );
    test.skip(
      result.decision === "no-answer",
      `whatsmychaincert.com, the chain builder that the page names, did not answer two times (${result.detail}). The steps before it passed.`,
    );
    const saved = await terminal.exec(
      `mkdir -p ~/.postgresql && cat > ${ROOT_CRT}`,
      result.chain,
    );
    expect(saved.code, `the chain is saved to ${ROOT_CRT}`).toBe(0);
    await terminal.step((session) => session.shell(fill(VERIFY_FULL), []));
    await terminal.step((session) => session.quitPsql());
    expect(
      await terminal.rows(
        "DOCS_TEST_VERIFY_URL",
        "SELECT 1 FROM pg_stat_ssl WHERE pid = pg_backend_pid() AND ssl",
      ),
      "the connection uses SSL",
    ).toBe(1);

    // The issuer of the certificate. The page says that it is Google Trust Services.
    const issuer = await terminal.exec(fill(ISSUER));
    expect(
      issuer.stdout.includes("Google Trust Services"),
      "the issuer is Google Trust Services",
    ).toBe(true);
  } finally {
    await terminal.close();
  }
});

// The parts of covered procedures, and the instructions outside a procedure, that no test runs.
test.skip("Connect to your database with a stricter SSL mode, the copy to the clipboard (pbcopy, xclip, clip.exe): the terminal of the test has no clipboard, so the test pastes the file into the box of the site", () => {});
