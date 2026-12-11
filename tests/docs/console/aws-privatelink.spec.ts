import { bindPage } from "../lib/labels.ts";
import { test } from "./console.ts";
import { checkManageEndpoints } from "./private-endpoints.ts";

const doc = bindPage(
  "src/content/docs/deploy/tiger-cloud/tiger-cloud-AWS/security/aws-privatelink.mdx",
);
const labels = {
  security: doc.label("Security"),
  privateEndpoints: doc.label("Private Endpoints"),
  manageEndpoints: doc.label("Manage endpoints"),
  createTheEndpoint: doc.label("Create the endpoint"),
  alias: doc.label("Alias"),
  claimIt: doc.label("Claim it"),
  endpointIdentifier: doc.label("Endpoint identifier"),
  claimConnection: doc.label("Claim connection"),
};

// The rest of the page needs an AWS account, a VPC and a private hosted zone.
test("Manage endpoints shows the AWS aliases and the claim form", async ({
  page,
}) => {
  // An AWS alias is the name of a VPC endpoint service.
  await checkManageEndpoints(page, labels, /^com\.amazonaws\.vpce\./);
});
