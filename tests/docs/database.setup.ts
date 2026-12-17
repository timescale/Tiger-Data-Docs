import { test as setup } from "@playwright/test";
import {
  createService,
  IMAGE,
  recordBaseline,
  startContainer,
  target,
} from "./lib/db.ts";

setup("start TimescaleDB", async () => {
  // The first run pulls the image, which can take some minutes. On Tiger Cloud, the create can
  // also take 1 minute, the new service 16 minutes, the password 3 minutes, and the first
  // connection 2 minutes (lib/cloud.ts and lib/db.ts).
  setup.setTimeout(target() === "cloud" ? 1_500_000 : 600_000);
  if (target() === "cloud") {
    // The container first: when Docker fails, the run creates no service.
    await startContainer();
    const service = await createService();
    const versions = await recordBaseline();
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
