// The page is a partial. The Azure private endpoint page and the Azure integration page render it.

import { bindPage } from "../lib/labels.ts";
import { test } from "./console.ts";
import { checkManageEndpoints } from "./private-endpoints.ts";

const doc = bindPage("src/partials/_azure-privatelink.mdx");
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

// The rest of the page needs an Azure subscription, a virtual network and a private DNS zone.
test("Manage endpoints shows the Azure aliases and the claim form", async ({
  page,
}) => {
  // An Azure alias is the alias of a Private Link service.
  await checkManageEndpoints(page, labels, /\.azure\.privatelinkservice\b/);
});
