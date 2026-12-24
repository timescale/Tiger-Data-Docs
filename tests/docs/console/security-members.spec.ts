// The page is a partial: the members pages for AWS and Azure render it.
//
// What the tests prove: `Members` > `Invite new member` invites an address; `Resend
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
// Each teardown runs also after a failure. It does not use the page: it reads with calls of its
// own, undoes the work by ID with the call of the control (callConsole, calls.ts), and confirms
// with a new read. The first test checks both reads.

import type { Page } from "@playwright/test";
import { projectId } from "./auth.ts";
import {
  bindPage,
  callConsole,
  captioned,
  chooseOption,
  clickAndWaitFor,
  expect,
  expectPath,
  marked,
  markRows,
  memberAddresses,
  needProjectActions,
  openProject,
  rowMenu,
  test,
  typeSecret,
} from "./console.ts";
import { invitesOfTest } from "./learn.ts";

const doc = bindPage("src/partials/_security-members.mdx", {
  covers: [
    "Add a user to your project",
    "Resend a project invitation",
    "Transfer project ownership",
    "Change roles of other users in a project",
  ],
  skips: {
    "Join a project":
      "it needs the mailbox of the invitee and a second account",
    "Change your current project":
      "it needs a second project, and the run must come back to this one",
    "Leave a project":
      "the account of the tests owns this project, and an owner has no leave control",
    "Remove users from a project":
      "it removes a real member. The test removes its own invitation with the same control",
    "Enforce MFA or SSO for all project members":
      "it blocks each member who does not meet the policy",
  },
});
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

// The invitations to the configured address, by a read of Console with the session of the run
// (callConsole), not by the page. The test invites only when none exists, so each one is the
// test's. Returns their IDs; the fixture learns the same IDs from the answer, for the guard.
async function invitationsToAddress(page: Page): Promise<string[]> {
  const data = await callConsole(page, "GetProjectInvites", {
    projectId: projectId(),
  });
  if (!Array.isArray(data.getProjectInvites))
    throw new Error("GetProjectInvites gave no list of invitations");
  return (data.getProjectInvites as { id?: unknown; email?: unknown }[])
    .filter(
      (invite) =>
        String(invite.email ?? "")
          .trim()
          .toLowerCase() === addresses.invite,
    )
    .map((invite) => String(invite.id));
}

// The role of a member by user ID, by a read of Console with the session of the run. Empty when
// the project has no such member.
async function roleOf(page: Page, userId: string): Promise<string> {
  const data = await callConsole(page, "GetProjectMembers", {
    projectId: projectId(),
  });
  if (!Array.isArray(data.getProjectMembers))
    throw new Error("GetProjectMembers gave no list of members");
  const member = (
    data.getProjectMembers as { userId?: unknown; rbacRole?: unknown }[]
  ).find((m) => m.userId === userId);
  return String(member?.rbacRole ?? "");
}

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

  // The teardowns of the gated tests read the invitations and the members with calls of their
  // own. Check both reads here, so that their answers are known to work. They change nothing.
  const invites = (
    await callConsole(page, "GetProjectInvites", {
      projectId: projectId(),
    })
  ).getProjectInvites as { id?: unknown }[];
  expect(
    Array.isArray(invites) &&
      invites.every((i) => ["string", "number"].includes(typeof i.id)),
    "the read of the invitations gives a list with IDs",
  ).toBe(true);
  const members = (
    await callConsole(page, "GetProjectMembers", {
      projectId: projectId(),
    })
  ).getProjectMembers as { userId?: unknown; rbacRole?: unknown }[];
  const owner = members.find((m) => m.rbacRole === "OWNER");
  expect(
    typeof owner?.userId === "string" &&
      (await roleOf(page, owner.userId)) === "OWNER",
    "the read of the members gives user IDs and roles",
  ).toBe(true);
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

  // The teardown does not use the page: it reads the invitations with a call of its own, cancels
  // each invitation of the test by its ID with the call of the remove control, and confirms with
  // a new read. An invitation that existed before the test invited is not the test's: it stays.
  test.afterEach(async ({ page, made }) => {
    if (!made.invited) return;
    const ofTest = async () =>
      invitesOfTest(await invitationsToAddress(page), made.invitesBefore);
    try {
      // A Console page gives the calls the session and the origin of the run.
      await openProject(page);
      const present = await ofTest();
      // The guard lets the cancel through only for an invitation of this test.
      for (const inviteId of present)
        await callConsole(page, "CancelProjectInvite", {
          inviteId,
          projectId: projectId(),
        });
      await expect
        .poll(async () => (await ofTest()).length, {
          message: "no invitation of this test is in the project",
          timeout: 30_000,
          intervals: [2_000],
        })
        .toBe(0);
      console.log(
        present.length
          ? "Removed the invitation of this test"
          : "The invitation of this test is gone",
      );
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
    // An invitation to the address from before is not this test's: the test does not invite, and
    // it touches none. The read is a call of Console, not the page, so a slow page cannot hide one.
    made.invitesBefore = await invitationsToAddress(page);
    test.skip(
      made.invitesBefore.length > 0,
      "an invitation to DOCTEST_INPUT_INVITE_EMAIL exists already. Remove it in Console > Members",
    );

    // From here on, each new invitation to the address is the test's (learn.ts).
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
    // A read of the invitations: Console lists one invitation to the address. The fixture learns
    // its ID from this answer, and the guard lets the resend and the remove act on it only.
    expect(
      await invitationsToAddress(page),
      "Console lists one invitation to the address",
    ).toHaveLength(1);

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

  // The teardown restores the role of before. It sets the role by the user ID with the call of the
  // role control, and confirms with a new read of Console. When the role is not restored, it uses
  // the drop-down of the page, and confirms again. A role that is still not restored fails the
  // test. One line says which path did the work. The guard lets the call through only for the
  // configured member, never for the owner, and never with the role Owner.
  test.afterEach(async ({ page, made }) => {
    const { userId, roleBefore: before } = made.member;
    if (!userId || !before) return;
    const restored = () =>
      expect
        .poll(() => roleOf(page, userId), {
          timeout: 30_000,
          intervals: [2_000],
        })
        .toBe(before)
        .then(
          () => true,
          () => false,
        );
    try {
      // A Console page gives the calls the session and the origin of the run.
      await openProject(page);
      if ((await roleOf(page, userId)) === before) {
        console.log(
          `Role restored already: the configured member is ${ROLE_NAMES[before]}`,
        );
        return;
      }
      let path = "direct call";
      try {
        await callConsole(page, "UpdateUserRole", {
          role: before,
          projectId: projectId(),
          userId,
        });
      } catch (error) {
        console.log(
          `The call of Console did not restore the role: ${(error as Error).message}`,
        );
      }
      if (!(await restored())) {
        path = "fallback (the controls of the page)";
        await openMembers(page);
        await chooseRole(page, before);
      }
      if (!(await restored()))
        throw new Error("the role is still not the role of before");
      console.log(
        `Role restored by ${path}: the configured member is ${ROLE_NAMES[before]} again`,
      );
    } catch (error) {
      throw new Error(
        `The role of the configured member may not be ${ROLE_NAMES[before] ?? before} now. Set it back in Console > Members. ${(error as Error).message}`,
      );
    }
  });

  test("change the role of a member", async ({ page, made }) => {
    needProjectActions();
    test.skip(!addresses.role, "DOCTEST_INPUT_ROLE_EMAIL is not set");
    // The role of before, from a read of Console before the page shows the members. The fixture
    // learns the user ID and the role from the answer.
    await openProject(page);
    await callConsole(page, "GetProjectMembers", { projectId: projectId() });
    await expect
      .poll(() => made.member.userId, {
        message:
          "DOCTEST_INPUT_ROLE_EMAIL is a member of the project, and not the owner",
      })
      .not.toBe("");
    const { userId, roleBefore: before } = made.member;
    expect(
      Object.keys(ROLE_NAMES),
      "a role that the drop-down offers",
    ).toContain(before);
    // Select another role in the drop-down. The change takes effect at once. The teardown puts the
    // role of before back.
    await openMembers(page);
    const other = before === "VIEWER" ? "DEVELOPER" : "VIEWER";
    await chooseRole(page, other);
    expect(await roleOf(page, userId), "the new role").toBe(other);
  });
});

// The parts of covered procedures, and the instructions outside a procedure, that no test runs.
test.skip("Transfer project ownership, from the click on the menu item on: it needs the password and the two-factor authentication of the owner, and it gives the project to another person", () => {});
