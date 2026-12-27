/**
 * Gallery of the transfer view's pane path bars (#5541): the real
 * `TransferPane`, fed long local, long remote and deep Windows paths, at a
 * comfortable and a narrow pane width, in the theme named by `?theme=`
 * (`dark` default, `light`, `solarized-dark`, `solarized-light`), plus two root
 * paths whose Up is disabled (#6404), and a pane whose listing failed (#8389).
 * Audited and screenshotted by
 * tests/visual/transferPanePaths.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";
import { DndContext } from "@dnd-kit/core";

import "../../../app/src/styles/global.css";
import "../../../app/src/components/TransferView/TransferView.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { TooltipProvider } from "../../../app/src/components/ui";
import { TransferPane } from "../../../app/src/components/TransferView/TransferPane";
import type { PaneListing } from "../../../app/src/components/TransferView/usePaneListing";
import type { FileEntry } from "../../../app/src/types/connection";

const THEMES = ["dark", "light", "solarized-dark", "solarized-light"];
const requested = new URLSearchParams(location.search).get("theme") ?? "dark";
const theme = THEMES.includes(requested) ? requested : "dark";
applyTheme(theme);

/** One pane to render. */
interface PaneCell {
  id: string;
  title: string;
  side: "local" | "remote";
  path: string;
  /** Pane width in CSS pixels (the view splits the tab in two). */
  width: number;
  /** Entry paths shown selected (#5591: the selected-row check reads these). */
  selected?: string[];
  /** A listing error to show (#8389: the shared error block). */
  error?: string;
}

const LONG_LOCAL = "/Users/arne/work/git/termiHubDev/dev2/termiHub/src/components/Sidebar";
const LONG_REMOTE = "/var/www/vhosts/example.com/releases/2026-11-13T00-41-12Z/public/assets/img";
const DEEP_WINDOWS =
  "C:/Users/Administrator/AppData/Local/Programs/termiHub/resources/plugins/ssh-tools";

const CELLS: PaneCell[] = [
  {
    id: "short-local",
    title: "Short local path, one row selected",
    side: "local",
    path: "/home/visual",
    width: 420,
    selected: ["/x/index.html"],
  },
  { id: "long-local", title: "Long local path", side: "local", path: LONG_LOCAL, width: 420 },
  { id: "long-remote", title: "Long remote path", side: "remote", path: LONG_REMOTE, width: 420 },
  { id: "deep-windows", title: "Deep Windows path", side: "local", path: DEEP_WINDOWS, width: 420 },
  { id: "narrow-local", title: "Long local, narrow", side: "local", path: LONG_LOCAL, width: 280 },
  {
    id: "narrow-remote",
    title: "Long remote, narrow",
    side: "remote",
    path: LONG_REMOTE,
    width: 280,
  },
  {
    id: "narrow-windows",
    title: "Deep Windows, narrow",
    side: "local",
    path: DEEP_WINDOWS,
    width: 280,
  },
  // #6404: at a root, Up is disabled and must read as unavailable, not pressed.
  { id: "root-remote", title: "Remote root, Up disabled", side: "remote", path: "/", width: 420 },
  { id: "root-windows", title: "Drive root, Up disabled", side: "local", path: "C:/", width: 280 },
  // #8389: a failed listing draws the sidebar's error block, without stale rows.
  {
    id: "error-remote",
    title: "Listing failed, permission denied",
    side: "remote",
    path: LONG_REMOTE,
    width: 420,
    error: "Couldn't list /var/www/private: Permission denied (os error 13)",
  },
];

const noopAsync = () => Promise.resolve();
const noop = () => {};

const ENTRIES: FileEntry[] = [
  {
    name: "assets",
    path: "/x/assets",
    isDirectory: true,
    size: 0,
    modified: "",
    permissions: null,
  },
  {
    name: "index.html",
    path: "/x/index.html",
    isDirectory: false,
    size: 2048,
    modified: "",
    permissions: null,
  },
  // #6439: a long file name keeps its end (its extension) when cut.
  {
    name: "quarterly-report-for-the-frankfurt-datacenter-2026-final.pdf",
    path: "/x/quarterly-report-for-the-frankfurt-datacenter-2026-final.pdf",
    isDirectory: false,
    size: 482113,
    modified: "",
    permissions: null,
  },
] as FileEntry[];

function listing(path: string, error: string | null = null): PaneListing {
  return {
    path,
    entries: ENTRIES,
    loading: false,
    error,
    navigate: noopAsync,
    refresh: noopAsync,
    retry: noopAsync,
    dismissError: noop,
    up: noopAsync,
    // Back has somewhere to go, Forward does not (#7101); at a root nothing does.
    backTarget: path === "/" || path === "C:/" ? null : "/srv/app/releases/2026.12.1/config",
    forwardTarget: null,
    back: noopAsync,
    forward: noopAsync,
    ops: {
      list: () => Promise.resolve([]),
      mkdir: noopAsync,
      rename: noopAsync,
      remove: noopAsync,
    },
  };
}

function Pane({ cell }: { cell: PaneCell }) {
  return (
    <figure
      className="tpg-cell"
      data-testid={`tpg-cell-${cell.id}`}
      data-path={cell.path}
      data-side={cell.side}
    >
      <figcaption className="tpg-caption">
        {cell.title} · {cell.width}px
      </figcaption>
      <div className="tpg-pane" style={{ width: cell.width }}>
        <TransferPane
          side={cell.side}
          title={cell.side === "local" ? "Local" : "web-01"}
          listing={listing(cell.path, cell.error ?? null)}
          initialSelected={cell.selected}
          onSelectionChange={noop}
          onCopy={noop}
          otherTitle={cell.side === "local" ? "web-01" : "Local"}
          onOpenFile={noop}
          copyBlocker={{ kind: "none" }}
          bookmarkScope={null}
        />
      </div>
    </figure>
  );
}

const GALLERY_CSS = `
  body { font-family: var(--font-family); color: var(--text-primary); background: var(--bg-primary); }
  .tpg { display: grid; grid-template-columns: repeat(2, max-content); gap: 20px 32px; padding: 20px; width: max-content; background: var(--bg-primary); }
  .tpg-cell { margin: 0; }
  .tpg-caption { font-size: 12px; color: var(--text-secondary); margin: 0 0 6px; }
  .tpg-pane { display: flex; height: 230px; }
`;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <style>{GALLERY_CSS}</style>
    <TooltipProvider>
      <DndContext>
        <div className="tpg" data-testid="transfer-pane-paths-gallery" data-theme={theme}>
          {CELLS.map((c) => (
            <Pane key={c.id} cell={c} />
          ))}
        </div>
      </DndContext>
    </TooltipProvider>
  </React.StrictMode>
);
