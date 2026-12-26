import { useAppStore } from "@/store/appStore";
import { Button } from "@/components/ui";
import { OPEN_DOWNLOADS_LABEL, openUpdateDownloads } from "./appUpdateActions";

/** Props for {@link OpenUpdateDownloadsButton}. */
export interface OpenUpdateDownloadsButtonProps {
  /** Primary when it is the way to install, secondary beside an in-app install. */
  primary: boolean;
  /** A develop build has one download page, so the label is singular (#5023). */
  develop: boolean;
  /** Run once the page opened (the popup dismisses itself). */
  onOpened?: () => void;
  /** Mark it as the F6 entry point of its landmark (#7172). */
  landmarkEntry?: boolean;
  "data-testid": string;
}

/**
 * "Open downloads page" for the offered update (#9111): the popup's and
 * Settings ▸ Updates' button, both through {@link openUpdateDownloads}. Hidden
 * while the update downloads, so it never invites a second, manual install of
 * the same version; it comes back when the download fails.
 */
export function OpenUpdateDownloadsButton({
  primary,
  develop,
  onOpened,
  landmarkEntry,
  "data-testid": testId,
}: OpenUpdateDownloadsButtonProps) {
  const downloading = useAppStore((s) => s.appUpdateInstall.phase === "downloading");
  if (downloading) return null;

  const handleOpen = async () => {
    await openUpdateDownloads();
    onOpened?.();
  };

  return (
    <Button
      variant={primary ? "primary" : "secondary"}
      size="sm"
      onClick={handleOpen}
      opensExternal
      data-landmark-entry={landmarkEntry || undefined}
      data-testid={testId}
    >
      {develop ? "Open download page" : OPEN_DOWNLOADS_LABEL}
    </Button>
  );
}
