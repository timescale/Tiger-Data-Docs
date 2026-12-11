import { test as setup } from "@playwright/test";
import { createService } from "./service.ts";

setup("create the Tiger Cloud service", async () => {
  // A new service usually takes one or two minutes. lib/cloud.ts waits up to 15.
  setup.setTimeout(1_200_000);
  const service = await createService();
  setup.info().annotations.push({ type: "service", description: service.name });
});
