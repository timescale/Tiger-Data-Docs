// The page is a partial: the members pages for AWS and Azure render it.
//
// What the old plan proved: `Members` > `Invite new member` invites an address; `Resend
// invitation` sends it again; `⋮` > `Remove` removes the invitation; the `⋮` menu of a member
// offers `Transfer project ownership`; the role of a member changes in the drop-down of the row;
// `Security` > `Authentication` shows `Enhanced authentication`.
//
// The addresses come from the environment, and each is a secret: no locator holds one (markRows),
// no field gets one with fill (typeSecret), and no message prints one.
// - DOCTEST_INPUT_INVITE_EMAIL: an address that the project owner controls. The test invites it.
// - DOCTEST_INPUT_ROLE_EMAIL: a member who accepted an invitation, and who is not the owner. The
//   test changes the role of this member and puts it back.
// - The test never acts on the account that it logs in as, or on DOCTEST_INPUT_OWNER_EMAIL
//   (memberAddresses in console.ts).
//
// The first two tests read the page and change nothing. The invitation and the role change run
// only when DOCS_TEST_PROJECT_ACTIONS is "true". The guard lets them act on the configured
// address, on the invitation that the test sent, and on the configured member only (guard.ts).
// Each teardown runs also after a failure and confirms its work in a new answer of Console.

import type { Page } from "@playwright/test";
import { bindPage } from "../lib/labels.ts";
import { projectId } from "./auth.ts";
import {
  captioned,
  chooseOption,
  clickAndWaitFor,
  expect,
  expectPath,
  loadAndRead,
  type MadeByTest,
  markRows,
  marked,
  memberAddresses,
  needProjectActions,
  openProject,
  rowMenu,
  test,
  typeSecret,
} from "./console.ts";

const doc = bindPage("src/partials/_security-members.mdx");
const MEMBERS = doc.label("Members");
const INVITE_NEW_MEMBER = doc.label("Invite new member");
const INVITE_MEMBER = doc.label("Invite member");
const RESEND_INVITATION = doc.label("Resend invitation");
const REMOVE = doc.label("Remove");
const TRANSFER_PROJECT_OWNERSHIP = doc.label("Transfer project ownership");
const SECURITY = doc.label("Security");
const AUTHENTICATION = doc.label("Authentication");
const ENHANCED_AUTHENTICATION = doc.label("Enhanced authentication");

// What Console shows, which the page describes in words: the field of the address, the default
// role of an invitation, the confirm button of a resend, and the names of the roles.
const TYPE_THE_EMAIL = "Type the email";
const VIEWER = "Viewer";
const RESEND = "Resend";
const ROLE_NAMES: Record<string, string> = {
  ADMIN: "Admin",
  DEVELOPER: "Developer",
  VIEWER: "Viewer",
};

const addresses = memberAddresses();
const membersPath = () => `/projects/${projectId()}/members`;

async function openMembers(page: Page): Promise<void> {
  await openProject(page);
  await page.getByRole("tab", { name: MEMBERS, exact: true }).click();
  await expectPath(page, /^\/projects\/<project>\/members$/);
  // The table is there when the row of the account of the test is there.
  await expect(
    page.getByText(/^Owner \(You\)$|\(You\)$/).first(),
  ).toBeVisible();
}

// The row of an address, marked in the page. Exactly one row must hold it.
async function rowOf(page: Page, address: string, mark: string) {
  await expect
    .poll(() => markRows(page, address, mark), {
      message: `one row of the members table holds the address (${mark})`,
    })
    .toBe(1);
  return marked(page, mark);
}

test("Members invites with an address and a role, and Security shows Enhanced authentication", async ({
  page,
}) => {
  // `Members`, then `Invite new member`. The test reads the dialog and closes it.
  await openMembers(page);
  await page
    .getByRole("button", { name: INVITE_NEW_MEMBER, exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: INVITE_NEW_MEMBER });
  await expect(
    dialog.getByRole("textbox", { name: TYPE_THE_EMAIL }),
  ).toBeVisible();
  await expect(dialog.getByText(VIEWER, { exact: true })).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: INVITE_MEMBER, exact: true }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();

  // `Security` > `Authentication`: the switch of `Enhanced authentication`. The test does not
  // turn it on: that blocks each member who does not use MFA or Google SSO.
  await page.getByRole("tab", { name: SECURITY, exact: true }).click();
  await page.getByRole("link", { name: AUTHENTICATION, exact: true }).click();
  await expectPath(page, /^\/projects\/<project>\/security\/authentication$/);
  await expect(
    captioned(page, ENHANCED_AUTHENTICATION, "checkbox").getByRole("checkbox"),
  ).toBeEnabled();
});

test("the ⋮ menu of a member offers Transfer project ownership", async ({
  page,
}) => {
  test.skip(!addresses.role, "DOCTEST_INPUT_ROLE_EMAIL is not set");
  await openMembers(page);
  const row = await rowOf(page, addresses.role, "member");
  await expect(
    row.getByText(/^Owner/),
    "the member is not the owner",
  ).toHaveCount(0);
  // The test looks at the item and closes the menu. It never clicks the item.
  await rowMenu(row).click();
  await expect(
    page.getByRole("menuitem", { name: TRANSFER_PROJECT_OWNERSHIP }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("menuitem", { name: TRANSFER_PROJECT_OWNERSHIP }),
  ).toBeHidden();
});

test.describe("an invitation of the test", () => {
  test.use({
    allowedMutations: [
      "InviteProjectMember",
      "ResendInviteProjectMember",
      "CancelProjectInvite",
    ],
  });

  // `⋮` > `Remove` on the row of the invitation, then `Remove` in the dialog.
  async function removeInvitation(page: Page): Promise<void> {
    const row = await rowOf(page, addresses.invite, "invite");
    await rowMenu(row).click();
    await page.getByRole("menuitem", { name: REMOVE, exact: true }).click();
    await clickAndWaitFor(
      page,
      page
        .getByRole("dialog")
        .getByRole("button", { name: REMOVE, exact: true }),
      "CancelProjectInvite",
    );
  }

  // The invitations to the configured address that Console lists, from a new load of the page.
  // The test checked that none existed before it invited, so each one is the test's.
  async function invitesLeft(page: Page): Promise<number> {
    const data = await loadAndRead(page, membersPath(), "GetProjectInvites");
    return ((data.getProjectInvites ?? []) as { email?: string }[]).filter(
      (invite) => invite.email?.trim().toLowerCase() === addresses.invite,
    ).length;
  }

  test.afterEach(async ({ page, made }) => {
    if (!made.invited) return;
    try {
      if (await invitesLeft(page)) {
        await openMembers(page);
        await removeInvitation(page);
      }
      expect(await invitesLeft(page), "invitations of this test").toBe(0);
      console.log("Removed the invitation of this test");
    } catch (error) {
      throw new Error(
        `The invitation of this test may still be in the project. Remove it in Console > Members. ${(error as Error).message}`,
      );
    }
  });

  test("invite a member, resend the invitation, and remove it", async ({
    page,
    made,
  }) => {
    needProjectActions();
    test.skip(!addresses.invite, "DOCTEST_INPUT_INVITE_EMAIL is not set");
    await openMembers(page);
    // An invitation to the address from before is not this test's: do not touch it.
    test.skip(
      (await markRows(page, addresses.invite, "invite")) > 0,
      "an invitation to DOCTEST_INPUT_INVITE_EMAIL exists already. Remove it in Console > Members",
    );

    // From here on, each invitation to the address is the test's (learn in console.ts).
    made.invited = true;

    // `Invite new member`, type the address, keep the role `Viewer`, and `Invite member`.
    await page
      .getByRole("button", { name: INVITE_NEW_MEMBER, exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: INVITE_NEW_MEMBER });
    await typeSecret(
      dialog.getByRole("textbox", { name: TYPE_THE_EMAIL }),
      addresses.invite,
    );
    await expect(dialog.getByText(VIEWER, { exact: true })).toBeVisible();
    await clickAndWaitFor(
      page,
      dialog.getByRole("button", { name: INVITE_MEMBER, exact: true }),
      "InviteProjectMember",
    );
    await expect(dialog).toBeHidden();
    await expect
      .poll(() => made.inviteIds.length, {
        message: "Console lists the invitation of this test",
      })
      .toBe(1);

    // `Resend invitation` on the row of the invitation, then `Resend`.
    const row = await rowOf(page, addresses.invite, "invite");
    await row.getByRole("button", { name: RESEND_INVITATION }).click();
    await clickAndWaitFor(
      page,
      page
        .getByRole("dialog")
        .getByRole("button", { name: RESEND, exact: true }),
      "ResendInviteProjectMember",
    );

    // Remove the invitation: `⋮` > `Remove`, then `Remove`.
    await removeInvitation(page);
    await expect
      .poll(() => markRows(page, addresses.invite, "invite"), {
        message: "the row of the invitation goes",
      })
      .toBe(0);
  });
});

test.describe("the role of the configured member", () => {
  test.use({ allowedMutations: ["UpdateUserRole"] });

  // Select a role in the drop-down of the row of the member, and wait for Console to save it.
  async function chooseRole(page: Page, role: string): Promise<void> {
    const row = await rowOf(page, addresses.role, "member");
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/query" &&
        (response.request().postData() ?? "").includes(
          '"operationName":"UpdateUserRole"',
        ),
    );
    await chooseOption(page, row, ROLE_NAMES[role]);
    expect((await saved).ok(), "the answer to UpdateUserRole").toBe(true);
  }

  // The role of the member, from a new load of the page.
  async function roleNow(page: Page, made: MadeByTest): Promise<string> {
    const data = await loadAndRead(page, membersPath(), "GetProjectMembers");
    const member = (
      (data.getProjectMembers ?? []) as { userId?: string; rbacRole?: string }[]
    ).find((m) => m.userId === made.member.userId);
    return member?.rbacRole ?? "";
  }

  test.afterEach(async ({ page, made }) => {
    const before = made.member.roleBefore;
    if (!before) return;
    try {
      if ((await roleNow(page, made)) !== before) {
        await openMembers(page);
        await chooseRole(page, before);
      }
      expect(await roleNow(page, made), "the role of the member").toBe(before);
      console.log(
        `Role restored: the configured member is ${ROLE_NAMES[before]} again`,
      );
    } catch (error) {
      throw new Error(
        `The role of the configured member may not be ${ROLE_NAMES[before] ?? before} now. Set it back in Console > Members. ${(error as Error).message}`,
      );
    }
  });

  test("change the role of a member, and put it back", async ({
    page,
    made,
  }) => {
    needProjectActions();
    test.skip(!addresses.role, "DOCTEST_INPUT_ROLE_EMAIL is not set");
    await openMembers(page);
    await expect
      .poll(() => made.member.userId, {
        message:
          "DOCTEST_INPUT_ROLE_EMAIL is a member of the project, and not the owner",
      })
      .not.toBe("");
    const before = made.member.roleBefore;
    expect(
      Object.keys(ROLE_NAMES),
      "a role that the drop-down offers",
    ).toContain(before);
    // Select another role in the drop-down. The change takes effect at once.
    const other = before === "VIEWER" ? "DEVELOPER" : "VIEWER";
    await chooseRole(page, other);
    expect(await roleNow(page, made), "the new role").toBe(other);
    // Put the role back.
    await openMembers(page);
    await chooseRole(page, before);
    expect(await roleNow(page, made), "the role of before").toBe(before);
  });
});

test.skip("Join a project: needs the mailbox of the invitee and a second account", () => {});
test.skip("Change your current project: needs a second project, and the run must come back to this one", () => {});
test.skip("Leave a project: the account of the tests owns this project, and an owner has no leave control", () => {});
test.skip("Transfer project ownership, the dialog: it needs the password and two-factor authentication of the owner, and it moves the project to another person", () => {});
test.skip("Remove users from a project: it removes a real member. The test removes its own invitation with the same control", () => {});
test.skip("Enforce MFA or SSO for all project members: it blocks each member who does not meet the policy", () => {});
