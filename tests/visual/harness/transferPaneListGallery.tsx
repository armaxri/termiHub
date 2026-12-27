/**
 * The transfer view's two panes with a large folder (#6643): the real
 * `TransferPane`s side by side in one dnd-kit context wired like the view's
 * (pointer sensor, folder-row-first collisions), in the theme named by
 * `?theme=`. The local pane lists 3,000 files (virtualized) with a few
 * selected; the remote pane has folders to drop onto and, like the view, a
 * connection picker in its header (#6662). Audited, dragged and
 * screenshotted by tests/visual/transferPaneList.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";
import { DndContext, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";

import "../../../app/src/styles/global.css";
import "../../../app/src/components/TransferView/TransferView.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { Select, TooltipProvider } from "../../../app/src/components/ui";
import { TransferPane } from "../../../app/src/components/TransferView/TransferPane";
import {
  FileDragSourceProvider,
  asFileDropData,
  fileListCollisionDetection,
} from "../../../app/src/components/FileList";
import { otherPaneOnly } from "../../../app/src/components/TransferView/paneDrop";
import type { PaneListing } from "../../../app/src/components/TransferView/usePaneListing";
import type { PaneFileOps } from "../../../app/src/components/TransferView/paneFileOps";
import { useAppStore } from "../../../app/src/store/appStore";
import type { FileEntry } from "../../../app/src/types/connection";

const THEMES = ["dark", "light", "solarized-dark", "solarized-light"];
const requested = new URLSearchParams(location.search).get("theme") ?? "dark";
const theme = THEMES.includes(requested) ? requested : "dark";
applyTheme(theme);

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-01T12:00:00Z");

function file(dir: string, name: string, i: number): FileEntry {
  return {
    name,
    path: `${dir}/${name}`,
    isDirectory: false,
    size: 1024 * ((i * 7919) % 50_000),
    modified: new Date(NOW - (i % 400) * DAY).toISOString(),
    // A mode, so a local row's menu offers Change permissions with it (#9610).
    permissions: "rw-r--r--",
  } as FileEntry;
}

function folder(dir: string, name: string): FileEntry {
  return {
    name,
    path: `${dir}/${name}`,
    isDirectory: true,
    size: 0,
    modified: new Date(NOW - 3 * DAY).toISOString(),
    permissions: null,
  } as FileEntry;
}

const LOCAL_DIR = "/home/visual/captures";
const LOCAL: FileEntry[] = [
  folder(LOCAL_DIR, "raw"),
  ...Array.from({ length: 3000 }, (_, i) =>
    file(LOCAL_DIR, `capture-${String(i).padStart(4, "0")}.pcap`, i)
  ),
];
const REMOTE_DIR = "/srv/app";
// Hidden entries are listed by default, with a dimmed name (#7145).
const REMOTE: FileEntry[] = [
  folder(REMOTE_DIR, ".ssh"),
  folder(REMOTE_DIR, "incoming"),
  folder(REMOTE_DIR, "logs"),
  folder(REMOTE_DIR, "releases"),
  file(REMOTE_DIR, "README.md", 3),
  file(REMOTE_DIR, "deploy.sh", 11),
  file(REMOTE_DIR, ".env", 5),
];

const noopAsync = () => Promise.resolve();
const noop = () => {};

// VS Code is installed, so the rows that open it show (#9610).
useAppStore.setState({ vscodeAvailable: true });

/**
 * The local pane changes attributes and opens VS Code on this computer
 * (#9610); the remote pane, with no session, offers neither.
 */
const LOCAL_EXTRA_OPS: Partial<PaneFileOps> = {
  setPermissions: noopAsync,
  setOwner: noopAsync,
  createSymlink: noopAsync,
  openInVscode: noopAsync,
};

function listing(
  path: string,
  entries: FileEntry[],
  extraOps: Partial<PaneFileOps> = {}
): PaneListing {
  return {
    path,
    entries,
    loading: false,
    error: null,
    navigate: noopAsync,
    refresh: noopAsync,
    retry: noopAsync,
    dismissError: noop,
    up: noopAsync,
    backTarget: null,
    forwardTarget: null,
    back: noopAsync,
    forward: noopAsync,
    ops: {
      list: () => Promise.resolve([]),
      mkdir: noopAsync,
      rename: noopAsync,
      remove: noopAsync,
      ...extraOps,
    },
  };
}

/** A name long enough that a title beside the picker would be cut (#6662). */
const REMOTE_TITLE = "build.example.com";

const LOCAL_LISTING = listing(LOCAL_DIR, LOCAL, LOCAL_EXTRA_OPS);
const REMOTE_LISTING = listing(REMOTE_DIR, REMOTE);

function Gallery() {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={fileListCollisionDetection}
      onDragEnd={(e) => {
        const over = asFileDropData(e.over?.data.current);
        document.body.dataset.lastDrop = over?.destEntry ? over.destDir : "pane";
      }}
    >
      <FileDragSourceProvider judge={otherPaneOnly}>
        <div className="tpl" data-testid="transfer-pane-list-gallery" data-theme={theme}>
          <TransferPane
            side="local"
            title="Local"
            listing={LOCAL_LISTING}
            onSelectionChange={noop}
            onCopy={() => {}}
            otherTitle={REMOTE_TITLE}
            onOpenFile={() => {}}
            copyBlocker={{ kind: "none" }}
            bookmarkScope={null}
          />
          <TransferPane
            side="remote"
            title={REMOTE_TITLE}
            listing={REMOTE_LISTING}
            onSelectionChange={noop}
            onCopy={() => {}}
            otherTitle="Local"
            onOpenFile={() => {}}
            copyBlocker={{ kind: "none" }}
            bookmarkScope={null}
            headerControls={
              <Select
                value="build"
                onChange={() => {}}
                options={[{ value: "build", label: REMOTE_TITLE }]}
                aria-label="Remote connection"
                data-testid="transfer-view-remote-picker"
              />
            }
          />
        </div>
      </FileDragSourceProvider>
    </DndContext>
  );
}

const GALLERY_CSS = `
  body { font-family: var(--font-family); color: var(--text-primary); background: var(--bg-primary); }
  .tpl { display: flex; gap: 8px; padding: 12px; width: 900px; height: 520px; background: var(--bg-primary); }
`;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <style>{GALLERY_CSS}</style>
    <TooltipProvider>
      <Gallery />
    </TooltipProvider>
  </React.StrictMode>
);
