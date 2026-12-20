import { useCallback, useState } from "react";
import { Disc, HardDrive, MemoryStick, Monitor, Network, Usb } from "lucide-react";
import {
  Button,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItem,
  MenuLabel,
  Tooltip,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { localListDrives } from "@/services/api";
import type { DriveKind } from "@/types/generated/DriveKind";
import type { LocalDrive } from "@/types/generated/LocalDrive";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { driveMenuLabel, pathDriveLetter } from "@/utils/localDrives";

/** Props for {@link FileBrowserDrivePicker}. */
export interface FileBrowserDrivePickerProps {
  /** The local path the browser shows; its drive is marked "current". */
  currentPath: string;
  /** Navigate the browser to a drive's root (`D:/`). */
  onNavigate: (path: string) => void;
  /** Prefix of every `data-testid` (`<prefix>-drives`, `<prefix>-drive-C:`). */
  testIdPrefix: string;
}

/** The icon of a drive kind, matching what Explorer's "This PC" shows. */
function DriveIcon({ kind }: { kind: DriveKind }) {
  const size = ICON_SIZE.sm;
  switch (kind) {
    case "removable":
      return <Usb size={size} />;
    case "network":
      return <Network size={size} />;
    case "optical":
      return <Disc size={size} />;
    case "ramDisk":
      return <MemoryStick size={size} />;
    default:
      return <HardDrive size={size} />;
  }
}

type DriveList =
  | { state: "loading" }
  | { state: "loaded"; drives: LocalDrive[] }
  | { state: "failed"; reason: string };

/**
 * The "This PC" drive menu at the start of a local Windows path bar (#7185).
 * Windows has no common root above `C:/`, so this is the way to reach `D:`, a
 * USB stick or a mapped network drive without typing the path. The drives are
 * read each time the menu opens, so a stick plugged in meanwhile shows up.
 * It is an ordinary menu button: Tab reaches it, Enter/Space/ArrowDown open
 * it, the arrow keys pick a drive.
 */
export function FileBrowserDrivePicker({
  currentPath,
  onNavigate,
  testIdPrefix,
}: FileBrowserDrivePickerProps) {
  const [list, setList] = useState<DriveList>({ state: "loading" });
  const current = pathDriveLetter(currentPath);

  const readDrives = useCallback(() => {
    setList({ state: "loading" });
    localListDrives().then(
      (drives) => setList({ state: "loaded", drives }),
      (err: unknown) => {
        const reason = errorMessage(err);
        frontendLog("file_browser", `listing local drives failed: ${reason}`);
        setList({ state: "failed", reason });
      }
    );
  }, []);

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (open) readDrives();
    },
    [readDrives]
  );

  return (
    <DropdownMenuRoot onOpenChange={handleOpenChange}>
      <Tooltip content="This PC: switch drive" side="bottom">
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="xs"
            iconOnly
            icon={<Monitor size={ICON_SIZE.xs} />}
            className="file-browser__path-drives"
            aria-label="This PC: switch drive"
            data-testid={`${testIdPrefix}-drives`}
          />
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="start" sideOffset={4} data-testid={`${testIdPrefix}-drives-menu`}>
        <MenuLabel>This PC</MenuLabel>
        {list.state === "loading" && (
          <MenuItem disabled data-testid={`${testIdPrefix}-drives-loading`}>
            Reading drives…
          </MenuItem>
        )}
        {list.state === "failed" && (
          <>
            {/* Why the drives could not be read, and a way to try again
                without closing the menu (#8319). */}
            <MenuItem
              disabled
              icon={
                <MEANING_ICONS.failure
                  size={ICON_SIZE.sm}
                  className={MEANING_TONE_CLASS.failure}
                  aria-hidden="true"
                />
              }
              description={list.reason}
              data-testid={`${testIdPrefix}-drives-error`}
            >
              Couldn&apos;t read the drives
            </MenuItem>
            <MenuItem
              icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} aria-hidden="true" />}
              onSelect={(event) => {
                event.preventDefault();
                readDrives();
              }}
              data-testid={`${testIdPrefix}-drives-retry`}
            >
              Try again
            </MenuItem>
          </>
        )}
        {list.state === "loaded" && list.drives.length === 0 && (
          <MenuItem disabled data-testid={`${testIdPrefix}-drives-empty`}>
            No drives found
          </MenuItem>
        )}
        {list.state === "loaded" &&
          list.drives.map((drive) => (
            <MenuItem
              key={drive.letter}
              icon={<DriveIcon kind={drive.kind} />}
              hint={drive.letter === current ? "current" : undefined}
              onSelect={() => onNavigate(drive.path)}
              data-testid={`${testIdPrefix}-drive-${drive.letter}`}
            >
              {driveMenuLabel(drive)}
            </MenuItem>
          ))}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
