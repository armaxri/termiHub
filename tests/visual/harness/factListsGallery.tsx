/**
 * The shared label / value fact list in two security confirmations (#9678),
 * from the real components: `?surface=sudo` is "Save with sudo" for a long
 * remote path, `link` the terminal's "Open link?" for a long URL. Every
 * backend command rejects. `?theme=` is `dark` (default) or `light`. Audited
 * by tests/visual/factLists.spec.ts.
 */

import ReactDOM from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

import "../../../app/src/styles/global.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { TooltipProvider } from "../../../app/src/components/ui";
import { SudoPromptDialog } from "../../../app/src/components/FileEditor/SudoPromptDialog";
import { TerminalLinkConfirmDialog } from "../../../app/src/components/Terminal/TerminalLinkConfirmDialog";
import { useTerminalLinkConfirmStore } from "../../../app/src/components/Terminal/terminalLinks";

/** A path long enough to need two lines at 800x600. */
const FACT_LIST_SUDO_PATH =
  "/etc/systemd/system/multi-user.target.wants/termihub-visual-check-very-long-unit-name.service";
/** A URL long enough to need two lines at 800x600. */
const FACT_LIST_LINK_URI =
  "https://downloads.example.com/releases/termihub/nightly/2026-12-27/termihub-universal-darwin.dmg?token=abcdef0123456789";

mockWindows("main");
mockIPC(() => {
  throw new Error("Permission denied (os error 13)");
});

const params = new URLSearchParams(location.search);
applyTheme(params.get("theme") === "light" ? "light" : "dark");
const surface = params.get("surface") ?? "sudo";
const noop = (): void => {};

if (surface === "link") {
  useTerminalLinkConfirmStore.setState({
    pending: { text: "https://github.com/armaxri/termiHub", uri: FACT_LIST_LINK_URI },
    settle: noop,
  });
}

function Gallery() {
  if (surface === "link") return <TerminalLinkConfirmDialog />;
  return (
    <SudoPromptDialog
      open
      hostLabel="deploy@build-01.internal.example.com:22"
      targetPath={FACT_LIST_SUDO_PATH}
      attempt={1}
      maxAttempts={3}
      onSubmit={noop}
      onCancel={noop}
    />
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <Gallery />
  </TooltipProvider>
);
