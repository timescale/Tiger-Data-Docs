// The Console login of the tests: the files that hold it, and the password login itself.
//
// The login setup saves the browser session to STATE_FILE, and each spec starts with it. A later
// local run reuses the file while Console still accepts the session, so it does not read the
// password again. Both files are in tests/docs/.auth/, which git ignores.

import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const CONSOLE_URL = "https://console.cloud.tigerdata.com";

export const AUTH_DIR = fileURLToPath(new URL("../.auth/", import.meta.url));
export const ENV_FILE = join(AUTH_DIR, "console.env");
export const STATE_FILE = join(AUTH_DIR, "state.json");

export function consoleCredentials(env = process.env): {
  email: string;
  password: string;
} {
  const missing = ["CONSOLE_EMAIL", "CONSOLE_PASSWORD"].filter((n) => !env[n]);
  if (missing.length)
    throw new Error(
      `the Console tests need ${missing.join(" and ")}; see tests/docs/README.md`,
    );
  return { email: env.CONSOLE_EMAIL!, password: env.CONSOLE_PASSWORD! };
}

export function projectId(env = process.env): string {
  const id = env.DOCTEST_PROJECT_ID;
  if (!id)
    throw new Error(
      "the Console tests need DOCTEST_PROJECT_ID; see tests/docs/README.md",
    );
  return id;
}
