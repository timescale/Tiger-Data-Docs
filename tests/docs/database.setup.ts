import { test as setup } from "@playwright/test";
import {
  createService,
  IMAGE,
  probeDatabasePerPage,
  startContainer,
  target,
} from "./lib/db.ts";

setup("start TimescaleDB", async () => {
  // The first run pulls the image, which can take some minutes. A new Tiger Cloud service takes
  // some minutes too.
  setup.setTimeout(target() === "cloud" ? 1_200_000 : 600_000);
  if (target() === "cloud") {
    // The container first: when Docker fails, the run creates no service.
    await startContainer();
    const service = await createService();
    const versions = await probeDatabasePerPage();
    setup.info().annotations.push({
      type: "database",
      description: `Tiger Cloud service ${service}: ${versions}`,
    });
    return;
  }
  const database = process.env.DOCS_TEST_PGURL
    ? "the server in DOCS_TEST_PGURL"
    : IMAGE;
  setup.info().annotations.push({ type: "database", description: database });
  await startContainer();
});
