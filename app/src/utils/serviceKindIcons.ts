import {
  ArrowLeftFromLine,
  ArrowRightToLine,
  FolderSync,
  Globe,
  HardDriveDownload,
  Link2,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import type { ServerType } from "@/types/embeddedServer";
import type { TunnelTypeKind } from "@/utils/tunnelTypeHelp";
import { MEANING_ICONS } from "@/utils/meaningIcons";

/** The technical kind of a service: a tunnel type or a file server type. */
export type ServiceKindType = TunnelTypeKind | ServerType;

/**
 * One glyph per kind of service (#8198). The New ▾ menu, a service's row in
 * Services, its row in Open connections and its editor tab all draw the glyph
 * from here, so a kind looks the same wherever it shows and HTTP is told from
 * TFTP, or a local tunnel from a SOCKS proxy, at a glance.
 *
 * `meaningIcons.guard.test.ts` keeps these apart from each other, from the
 * connection-type glyphs and from `MEANING_ICONS`.
 */
export const SERVICE_KIND_ICONS = {
  local: ArrowRightToLine,
  remote: ArrowLeftFromLine,
  dynamic: Waypoints,
  http: Globe,
  ftp: FolderSync,
  tftp: HardDriveDownload,
} as const satisfies Record<ServiceKindType, LucideIcon>;

/** The family of a kind: the prefix of its New ▾ entry id. */
export function serviceKindFamily(type: ServiceKindType): "tunnel" | "server" {
  return type === "local" || type === "remote" || type === "dynamic" ? "tunnel" : "server";
}

/**
 * The glyph of a service of `type`; a service whose kind is not known yet (a
 * new tunnel before its type is chosen) draws the generic service glyph.
 */
export function serviceKindIcon(type: ServiceKindType | undefined | null): LucideIcon {
  return type ? SERVICE_KIND_ICONS[type] : MEANING_ICONS.service;
}

/**
 * The `data-icon` id a drawn kind glyph carries: its New ▾ entry's id
 * (`tunnel-local`, `server-http`, …), or `service` when the kind is not known.
 */
export function serviceKindIconId(type: ServiceKindType | undefined | null): string {
  return type ? `${serviceKindFamily(type)}-${type}` : "service";
}

/** The glyph of a chained hop (#2597): the link, not its kind. */
export const SERVICE_HOP_ICON: LucideIcon = Link2;

/** What a service's glyph is drawn from: its kind, and whether it is a hop. */
export interface ServiceGlyphOf {
  type: ServiceKindType | undefined | null;
  /** A chained hop (#2597) draws the link instead of its kind. */
  hop?: boolean;
}

/**
 * The glyph a service draws wherever it shows (#8198, #8500): its row in
 * Services and in Open connections, and its palette entries. A hop draws the
 * link, any other service its kind's glyph.
 */
export function serviceGlyph({ type, hop = false }: ServiceGlyphOf): LucideIcon {
  return hop ? SERVICE_HOP_ICON : serviceKindIcon(type);
}

/** The `data-icon` id of {@link serviceGlyph}: `hop`, else its kind's id. */
export function serviceGlyphId({ type, hop = false }: ServiceGlyphOf): string {
  return hop ? "hop" : serviceKindIconId(type);
}
