import { test as teardown } from "@playwright/test";
import { removeContainer } from "./lib/db.ts";

teardown("remove TimescaleDB", async () => {
  await removeContainer();
});
