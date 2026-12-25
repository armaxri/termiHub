/**
 * Failure octagons outside banners (#8242, #8243), from the real components:
 * `?surface=empty` draws the file browser's full-pane connect error as
 * `FileBrowser` does (an `EmptyState` with `tone="failure"`), `ssh-config` the
 * real "Import from ~/.ssh/config" dialog whose read fails, and `rdp-folder`
 * the real remote-desktop "Upload to folder" dialog whose listing fails.
 * Every backend command rejects. `?theme=` is `dark` (default) or `light`.
 * Audited by tests/visual/failureTones.spec.ts.
 */

import ReactDOM from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

import "../../../app/src/styles/global.css";
import "../../../app/src/components/Sidebar/FileBrowser.css";
import "../../../app/src/components/RemoteDesktop/RemoteDesktopTab.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { Button, EmptyState, TooltipProvider } from "../../../app/src/components/ui";
import { ICON_SIZE } from "../../../app/src/components/ui/iconSize";
import { MEANING_ICONS } from "../../../app/src/utils/meaningIcons";
import { SshConfigImportDialog } from "../../../app/src/components/ConnectionEditor/SshConfigImportDialog";
import { RemoteDesktopUploadFolderDialog } from "../../../app/src/components/RemoteDesktop/RemoteDesktopUploadFolderDialog";

mockWindows("main");
mockIPC(() => {
  throw new Error("Permission denied (os error 13)");
});

const params = new URLSearchParams(location.search);
applyTheme(params.get("theme") === "light" ? "light" : "dark");
const surface = params.get("surface") ?? "empty";
const noop = (): void => {};

function Gallery() {
  if (surface === "ssh-config")
    return <SshConfigImportDialog open onOpenChange={noop} onImport={noop} />;
  if (surface === "rdp-folder")
    return (
      <RemoteDesktopUploadFolderDialog
        open
        host="build.example.com"
        defaultDir="~/Desktop"
        listFolders={() => Promise.reject(new Error("The folder ~/Desktop does not exist."))}
        onSubmit={noop}
        onCancel={noop}
      />
    );
  return (
    <div style={{ width: 320, height: "100%" }} data-testid="failure-tones-file-browser">
      <div className="file-browser">
        <EmptyState
          tone="failure"
          icon={<MEANING_ICONS.failure size={ICON_SIZE.md} aria-hidden />}
          title="Couldn't connect to build.example.com: the connection was refused."
          announce="alert"
          action={
            <Button size="sm" onClick={noop}>
              Retry
            </Button>
          }
          data-testid="failure-tones-empty"
        />
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <Gallery />
  </TooltipProvider>
);
