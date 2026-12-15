/**
 * The real `PermissionsDialog` (#6657), open on one file whose `ls`-style mode
 * is named by `?perm=` (default `rwsr-sr-x`, i.e. 6755), in the theme named by
 * `?theme=` (`dark` default, `light`, `solarized-dark`, `solarized-light`).
 * Audited by tests/visual/permissionsOctal.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";

import "../../../app/src/styles/global.css";
import "../../../app/src/components/Sidebar/FileBrowser.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { TooltipProvider } from "../../../app/src/components/ui";
import { PermissionsDialog } from "../../../app/src/components/Sidebar/PermissionsDialog";
import type { FileEntry } from "../../../app/src/types/connection";

const THEMES = ["dark", "light", "solarized-dark", "solarized-light"];
const params = new URLSearchParams(location.search);
const requested = params.get("theme") ?? "dark";
const theme = THEMES.includes(requested) ? requested : "dark";
applyTheme(theme);

const entry: FileEntry = {
  name: "deploy-helper",
  path: "/usr/local/bin/deploy-helper",
  isDirectory: false,
  size: 18_432,
  modified: "2026-11-30T09:12:00Z",
  permissions: params.get("perm") ?? "rwsr-sr-x",
  writable: true,
};

const noop = () => {};
const apply = () => Promise.resolve();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider>
      <PermissionsDialog entry={entry} onApply={apply} onClose={noop} />
    </TooltipProvider>
  </React.StrictMode>
);
