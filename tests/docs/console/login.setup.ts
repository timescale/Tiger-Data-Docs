// Log in to Tiger Cloud Console once for the run, and save the session for the specs.
//
// A saved session that Console still accepts is used again, so a local run reads the password
// only when the session has expired. Only password login works: an account with SSO cannot log in
// here.

import { chmodSync, existsSync, mkdirSync } from "node:fs";
import {
  expect,
  test as setup,
  type Browser,
  type Page,
} from "@playwright/test";
import {
  AUTH_DIR,
  CONSOLE_URL,
  consoleCredentials,
  projectId,
  STATE_FILE,
} from "./auth.ts";
import { expectPath } from "./console.ts";

async function closeCookieBanner(page: Page): Promise<void> {
  await page.addLocatorHandler(
    page.getByRole("dialog", { name: "Cookie Consent Banner" }),
    (banner) =>
      banner.getByRole("button", { name: "Close this dialog" }).click(),
  );
}

async function save(page: Page): Promise<void> {
  await page.context().storageState({ path: STATE_FILE });
  chmodSync(STATE_FILE, 0o600);
}

// Console sends a browser without a valid session to the login page.
async function savedSessionWorks(browser: Browser): Promise<boolean> {
  const context = await browser.newContext({
    baseURL: CONSOLE_URL,
    storageState: STATE_FILE,
  });
  try {
    const page = await context.newPage();
    await closeCookieBanner(page);
    await page.goto(`/projects/${projectId()}/services`);
    const projectTabs = page.getByRole("tab", { name: "Services" });
    const loginButton = page.getByRole("button", {
      name: "Log in",
      exact: true,
    });
    await expect(projectTabs.or(loginButton)).toBeVisible();
    if (!(await projectTabs.isVisible())) return false;
    // Console renews the cookies of a session that it accepts. Keep the new ones.
    await save(page);
    return true;
  } finally {
    await context.close();
  }
}

setup("log in to Tiger Cloud Console", async ({ browser, page }) => {
  mkdirSync(AUTH_DIR, { recursive: true, mode: 0o700 });
  if (existsSync(STATE_FILE) && (await savedSessionWorks(browser))) {
    console.log("Console: the saved session works; no new login");
    return;
  }
  const { email, password } = consoleCredentials();
  await closeCookieBanner(page);
  await page.goto("/login");
  // The step names and the logs show the names of the fields, never their values.
  await page.getByRole("textbox", { name: "Your email" }).fill(email);
  await page.getByRole("textbox", { name: "Your password" }).fill(password);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expectPath(page, /^\/projects\//);
  await save(page);
  console.log("Console: logged in with the password; session saved");
});
