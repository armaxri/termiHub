import type { LucideIcon } from "lucide-react";
import { t, type MessageId } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import type { ServerType } from "@/types/embeddedServer";
import type { TunnelTypeKind } from "@/utils/tunnelTypeHelp";
import { SERVICE_KIND_ICONS } from "@/utils/serviceKindIcons";

/** One way to make a service, named by what the user wants to do (#6028). */
export interface NewServiceEntry {
  id: `tunnel-${TunnelTypeKind}` | `server-${ServerType}`;
  /** "Reach something through a server". */
  label: string;
  /** "SSH tunnel, local (ssh -L)". */
  technical: string;
  /** "Such as a database." */
  example?: string;
  /** Its kind's glyph, the same one its rows draw (`SERVICE_KIND_ICONS`, #8198). */
  icon: LucideIcon;
  /** More words that find it in the command palette. */
  words: readonly string[];
  open: () => void;
  /** Make it inside a Services folder of its group (the folder's New ▸, #9823). */
  openIn: (folderId: string) => void;
}

export interface NewServiceGroup {
  id: "ssh" | "share";
  label: string;
  entries: NewServiceEntry[];
}

function tunnel(
  type: TunnelTypeKind,
  label: MessageId,
  technical: MessageId,
  words: readonly string[],
  example: MessageId
): NewServiceEntry {
  return {
    id: `tunnel-${type}`,
    label: t(label),
    technical: t(technical),
    example: t(example),
    icon: SERVICE_KIND_ICONS[type],
    words: ["SSH tunnel", "port forwarding", ...words],
    open: () => useAppStore.getState().openTunnelEditorTab(null, { tunnelType: type }),
    openIn: (folderId) =>
      useAppStore.getState().openTunnelEditorTab(null, { tunnelType: type, folderId }),
  };
}

function server(
  type: ServerType,
  label: MessageId,
  technical: MessageId,
  words: readonly string[]
): NewServiceEntry {
  return {
    id: `server-${type}`,
    label: t(label),
    technical: t(technical),
    icon: SERVICE_KIND_ICONS[type],
    words: ["file server", "share a folder", ...words],
    open: () => useAppStore.getState().openServerEditorTab(null, { serverType: type }),
    openIn: (folderId) =>
      useAppStore.getState().openServerEditorTab(null, { serverType: type, folderId }),
  };
}

/** The entries of the New menu, in the order every surface lists them. */
export function newServiceGroups(): NewServiceGroup[] {
  return [
    {
      id: "ssh",
      label: t("service.new.group.ssh"),
      entries: [
        tunnel(
          "local",
          "service.new.local",
          "service.new.local.technical",
          ["forward a port", "ssh -L"],
          "service.new.local.example"
        ),
        tunnel(
          "remote",
          "service.new.remote",
          "service.new.remote.technical",
          ["reverse tunnel", "ssh -R"],
          "service.new.remote.example"
        ),
        tunnel(
          "dynamic",
          "service.new.dynamic",
          "service.new.dynamic.technical",
          ["SOCKS proxy", "ssh -D"],
          "service.new.dynamic.example"
        ),
      ],
    },
    {
      id: "share",
      label: t("service.new.group.share"),
      entries: [
        server("http", "service.new.http", "service.new.http.technical", ["HTTP"]),
        server("ftp", "service.new.ftp", "service.new.ftp.technical", ["FTP"]),
        server("tftp", "service.new.tftp", "service.new.tftp.technical", [
          "TFTP",
          "firmware",
          "network boot",
        ]),
      ],
    },
  ];
}
