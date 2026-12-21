import { test as teardown } from "@playwright/test";
import { deleteService, removeContainer, target } from "./lib/db.ts";

teardown("remove TimescaleDB", async () => {
  try {
    if (target() === "cloud") await deleteService();
  } finally {
    await removeContainer();
  }
});
