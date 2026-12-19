/** The Network tools sections' ids in the one sections store (#8162). */
export const NETWORK_SECTIONS = {
  quick: "networkTools.quickActions",
  monitors: "networkTools.monitors",
  local: "networkTools.thisComputer",
} as const;

/** Ids of the sections' content, named by their headers' `aria-controls`. */
export const QUICK_CONTENT_ID = "network-quick-actions-content";
export const MONITORS_CONTENT_ID = "network-monitors-content";
export const LOCAL_CONTENT_ID = "network-this-computer-content";
