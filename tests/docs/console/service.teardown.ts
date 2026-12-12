import { test as teardown } from "./console.ts";
import { deleteService } from "./service.ts";

teardown("delete the Tiger Cloud service", async ({ serviceKey }) => {
  const result = await deleteService(serviceKey);
  if (result) console.log(`Tiger Cloud service (${serviceKey}): ${result}`);
});
