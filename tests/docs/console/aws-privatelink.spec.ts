import { bindPage, test } from "./console.ts";
import { checkManageEndpoints } from "./private-endpoints.ts";

const doc = bindPage(
  "src/content/docs/deploy/tiger-cloud/tiger-cloud-AWS/security/aws-privatelink.mdx",
  {
    covers: ["Set up a private endpoint connection"],
    skips: {
      "Migrate from a configured IP address":
        "it needs an endpoint that is claimed, and an AWS account to make one",
      "Migrate from VPC peering to PrivateLink without downtime":
        "it needs a service attached to a peering VPC, and a claimed endpoint in AWS",
    },
  },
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

// The parts of covered procedures, and the instructions outside a procedure, that no test runs.
test.skip('Set up a private endpoint connection, from "Create a VPC endpoint in AWS" on: it needs an AWS account, a VPC with subnets in two availability zones and a private hosted zone. The test stops at the claim form', () => {});
