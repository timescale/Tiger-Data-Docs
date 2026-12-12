import { test as setup } from "@playwright/test";
import { IMAGE, startContainer } from "./lib/db.ts";

setup("start TimescaleDB", async () => {
  // The first run pulls the image, which can take some minutes.
  setup.setTimeout(600_000);
  const database = process.env.DOCS_TEST_PGURL
    ? "the server in DOCS_TEST_PGURL"
    : IMAGE;
  setup.info().annotations.push({ type: "database", description: database });
  await startContainer();
});
