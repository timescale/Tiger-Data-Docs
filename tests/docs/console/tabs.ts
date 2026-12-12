// The top tabs of a service page in Console, and the path that each tab opens. openServiceTab in
// console.ts clicks a tab and checks that the page moved to its path.

// The segment of the path after /services/<id>/ that each top tab opens, by the label of the tab.
// Earlier runs show `Overview` (/overview) and `Actions` (/actions/goals). The Console bundle
// shows `Explorer` (/explorer/general), `Monitoring` (/monitoring/...) and `Operations`
// (/operations/...): no run shows which page of `Monitoring` and `Operations` a tab opens. So the
// check takes any page below the segment.
const TAB_SEGMENTS: Record<string, string> = {
  Overview: "overview",
  Explorer: "explorer",
  Monitoring: "monitoring",
  Actions: "actions",
  Operations: "operations",
};

// Is the page, by its path, on the tab with this label? The path has the project ID replaced
// (pathOf in console.ts). The service can be any service: a read replica set has a page with its
// own ID.
export function onTab(path: string, label: string): boolean {
  const segment = TAB_SEGMENTS[label];
  if (!segment) throw new Error(`no path is known for the tab ${label}`);
  return new RegExp(
    `^/projects/<project>/services/[^/]+/${segment}(/[^/]+)*$`,
  ).test(path);
}

// The path with the project ID and the service ID replaced, for a message: the logs are public.
export function hideIds(path: string): string {
  return path
    .replace(/^\/projects\/[^/]+/, "/projects/<project>")
    .replace(/^(\/projects\/<project>\/services\/)[^/]+/, "$1<service>");
}

// The line of the log when a click did not take, and the error when the second click did not
// take either. They name the tab and a path without IDs, and no text of the page.
export const clickedAgain = (label: string): string =>
  `The click on the ${label} tab did not take; clicked again`;
export const tabNotOpened = (label: string, path: string): string =>
  `The ${label} tab did not open after two clicks: the page is on ${hideIds(path)}`;
