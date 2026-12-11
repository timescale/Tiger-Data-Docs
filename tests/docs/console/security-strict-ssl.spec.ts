// The page is a partial. The strict SSL pages for AWS and Azure render it.
//
// What the old plan proved: psql connects with sslmode=verify-full against the trust store of the
// system; the page's openssl command writes the certificate bundle; whatsmychaincert.com makes the
// full chain from it; psql connects with sslmode=verify-full against that chain; the issuer is
// Google Trust Services; the connection uses SSL. The test proves the same on the run's service,
// with the page's commands, in the terminal of a reader.
//
// Not run: "Copy the bundle to your clipboard" (pbcopy, xclip, clip.exe). The terminal has no
// clipboard, so the test pastes the file into the box of the site.

import { bindPage } from "../lib/labels.ts";
import { escapeRegExp, expect, test } from "./console.ts";
import { connection, databasePassword } from "./service.ts";
import { ConsoleTerminal } from "./terminal.ts";

const doc = bindPage("src/partials/_security-strict-ssl.mdx");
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

    const site = await page.context().newPage();
    try {
      await site.goto("https://whatsmychaincert.com/");
      // The box of the page: the form that takes a pasted certificate.
      const form = site.locator("form").filter({
        has: site.getByRole("textbox", { name: /^Paste your certificate/ }),
      });
      await form.getByRole("textbox").fill(bundle.stdout);
      await form
        .getByRole("checkbox", {
          name: new RegExp(`^${escapeRegExp(INCLUDE_ROOT)}`),
        })
        .check();
      const download = site.waitForEvent("download");
      await form
        .getByRole("button", { name: GENERATE_CHAIN, exact: true })
        .click();
      const chain = await (await download).createReadStream();
      const parts: Buffer[] = [];
      for await (const part of chain) parts.push(part as Buffer);
      const saved = await terminal.exec(
        `mkdir -p ~/.postgresql && cat > ${ROOT_CRT}`,
        Buffer.concat(parts).toString("utf8"),
      );
      expect(saved.code, `the chain is saved to ${ROOT_CRT}`).toBe(0);
    } finally {
      await site.close();
    }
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
