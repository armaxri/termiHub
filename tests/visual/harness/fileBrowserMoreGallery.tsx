/**
 * The "more entries" footer of a session folder larger than one listing
 * (#7747, #7822), rendered by the real `FileBrowserMoreEntries` at the default
 * sidebar width. `?state=` is `partial` (default: the first page loaded),
 * `hidden` (hidden files hidden, so the count names them), `filter` (a filter
 * typed, so it counts the matches in the loaded entries) or `error` (the next
 * page failed: an error alert with Retry). `?theme=` is `dark` (default) or
 * `light`. Audited by tests/visual/fileBrowserMoreEntries.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";

import "../../../app/src/styles/global.css";
import { applyTheme } from "../../../app/src/themes/engine";
import type { FileBrowserListingCounts } from "../../../app/src/components/Sidebar/FileBrowserMoreEntries";

// The store module touches IPC when it loads; nothing here needs a backend.
mockIPC(() => undefined);

const params = new URLSearchParams(location.search);
applyTheme(params.get("theme") === "light" ? "light" : "dark");
const state = params.get("state") ?? "partial";

const { TooltipProvider } = await import("../../../app/src/components/ui");
const { useAppStore } = await import("../../../app/src/store/appStore");
const { FileBrowserMoreEntries } =
  await import("../../../app/src/components/Sidebar/FileBrowserMoreEntries");

const PATH = "/var/log/huge";

useAppStore.setState({
  sessionFileBrowserId: "s1",
  sessionListingMore: {
    sessionId: "s1",
    path: PATH,
    nextCursor: "50000",
    loading: false,
    error:
      state === "error" ? "Couldn't list the rest of this folder: the connection closed." : null,
  },
  loadMoreSession: () => Promise.resolve(),
});

const COUNTS: Record<string, FileBrowserListingCounts> = {
  partial: { loaded: 50000, hidden: 0, filterQuery: "", matches: 50000 },
  hidden: { loaded: 50000, hidden: 1300, filterQuery: "", matches: 48700 },
  filter: { loaded: 50000, hidden: 0, filterQuery: "auth", matches: 12 },
  error: { loaded: 50000, hidden: 0, filterQuery: "", matches: 50000 },
};

/** The sidebar's default width, with the pane's own background. */
const SLOT: React.CSSProperties = {
  width: 300,
  display: "flex",
  flexDirection: "column",
  background: "var(--bg-secondary)",
};

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider>
      <div style={SLOT} data-testid="file-browser-more-slot">
        <FileBrowserMoreEntries path={PATH} counts={COUNTS[state] ?? COUNTS.partial} />
      </div>
    </TooltipProvider>
  </React.StrictMode>
);
