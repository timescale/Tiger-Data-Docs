import { expect, test } from "@playwright/test";
import { clickedAgain, hideIds, onTab, tabNotOpened } from "./tabs.ts";

const SERVICE = "/projects/<project>/services/abc123defg";

test("a top tab is open on its own page and on each page below it, of any service", () => {
  expect(onTab(`${SERVICE}/overview`, "Overview")).toBe(true);
  expect(onTab(`${SERVICE}/actions/goals`, "Actions")).toBe(true);
  expect(
    onTab(`${SERVICE}/actions/import/file/import-from-computer`, "Actions"),
  ).toBe(true);
  expect(onTab(`${SERVICE}/explorer/general`, "Explorer")).toBe(true);
  expect(onTab(`${SERVICE}/monitoring/jobs`, "Monitoring")).toBe(true);
  expect(onTab(`${SERVICE}/operations`, "Operations")).toBe(true);
  expect(onTab(`${SERVICE}/operations/management`, "Operations")).toBe(true);
  // A read replica set has its own ID.
  expect(
    onTab(
      "/projects/<project>/services/replica0001/operations/resources",
      "Operations",
    ),
  ).toBe(true);
});

test("a top tab is not open on another tab, another segment, or a page that is not of a service", () => {
  expect(onTab(`${SERVICE}/overview`, "Operations")).toBe(false);
  expect(onTab(`${SERVICE}/operationsx`, "Operations")).toBe(false);
  expect(onTab(`${SERVICE}`, "Operations")).toBe(false);
  expect(onTab("/projects/<project>/services", "Operations")).toBe(false);
  expect(onTab("/projects/<project>/security/ipAllowList", "Operations")).toBe(
    false,
  );
  // The path must have the project ID replaced, as pathOf gives it.
  expect(
    onTab("/projects/p123/services/abc123defg/operations", "Operations"),
  ).toBe(false);
  expect(() => onTab(`${SERVICE}/overview`, "Settings")).toThrow(
    "no path is known for the tab Settings",
  );
});

test("the messages name the tab and a path without IDs", () => {
  expect(clickedAgain("Operations")).toBe(
    "The click on the Operations tab did not take; clicked again",
  );
  expect(tabNotOpened("Operations", `${SERVICE}/overview`)).toBe(
    "The Operations tab did not open after two clicks: the page is on /projects/<project>/services/<service>/overview",
  );
  expect(
    hideIds("/projects/p123/services/abc123defg/operations/resources"),
  ).toBe("/projects/<project>/services/<service>/operations/resources");
  expect(hideIds("/projects/<project>/services")).toBe(
    "/projects/<project>/services",
  );
  expect(hideIds("/projects/p123/security/ipAllowList")).toBe(
    "/projects/<project>/security/ipAllowList",
  );
});
