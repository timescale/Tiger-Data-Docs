// The page is a partial. The compute pages for AWS and Azure render it.

import { cloudClient, readCredentials } from "../lib/cloud.ts";
import {
  bindPage,
  captioned,
  chooseOption,
  expect,
  expectPath,
  expectRestarted,
  markRestart,
  openProject,
  selectService,
  test,
} from "./console.ts";

const doc = bindPage("src/partials/_change-resources.mdx", {
  covers: ["Update compute resources for a service"],
});
const OPERATIONS = doc.label("Operations");
const COMPUTE_AND_STORAGE = doc.label("Compute and storage");
const CPU_MEMORY = doc.label("CPU/Memory");
const APPLY = doc.label("Apply");

// The resize is of the run's own service only (guard.ts).
test.use({ allowedMutations: ["ResizeInstance"] });

// The page says that the allocation can go up or down. The test goes one size up, then back to the
// smallest size, so the next specs get the service as it was.
test("resize the service up, then back down", async ({ page, service }) => {
  test.setTimeout(1_200_000);
  const cpu = async () => {
    const found = (await cloudClient(readCredentials()).getService(
      service.id,
    )) as { resources?: { spec?: { cpu_millis?: number } }[] };
    return found.resources?.[0]?.spec?.cpu_millis;
  };

  await openProject(page);
  await selectService(page, service);
  // markRestart opens the service again before each change.
  for (const [option, millis] of [
    ["1 CPU / 4 GiB Memory", 1000],
    ["0.5 CPU / 2 GiB Memory", 500],
  ] as const) {
    await markRestart(page, service);
    await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
    await page
      .getByRole("link", { name: COMPUTE_AND_STORAGE, exact: true })
      .click();
    await expectPath(page, /\/operations\/resources$/);
    await chooseOption(page, captioned(page, CPU_MEMORY), option);
    await page.getByRole("button", { name: APPLY, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Apply changes?" });
    await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(cpu, { timeout: 300_000 }).toBe(millis);
    // The service restarts with the new compute. Wait until it has, and runs SQL again.
    await expectRestarted(page, service);
  }
});
