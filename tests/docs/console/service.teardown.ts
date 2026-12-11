import { test as teardown } from "@playwright/test";
import { deleteService } from "./service.ts";

teardown("delete the Tiger Cloud service", async () => {
  const result = await deleteService();
  if (result) console.log(`Tiger Cloud service: ${result}`);
});
