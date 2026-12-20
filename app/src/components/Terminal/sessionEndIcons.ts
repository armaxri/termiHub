import { WifiOff, CheckCircle2, Usb } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import type { PaneNoticeTone } from "@/components/ui";
import type { SessionEndKind } from "./dropCopy";

/**
 * The icon per kind of session end (#5910), shared by the session-end strip
 * and the view-mode banner so both show the same one (#5955): only a dropped
 * link shows WifiOff, a process exit shows a terminal.
 */
export const SESSION_END_ICONS: Record<SessionEndKind, typeof WifiOff> = {
  exited: MEANING_ICONS.terminal,
  ended: CheckCircle2,
  user: MEANING_ICONS.disconnect,
  device: Usb,
  link: WifiOff,
};

/**
 * The tint per kind of session end (#8040), shared by the session-end strip
 * and the view-mode banner: a process end or a user's disconnect is calm, a
 * dropped link or an unplugged device is a warning.
 */
export const SESSION_END_TONES: Record<SessionEndKind, PaneNoticeTone> = {
  exited: "neutral",
  ended: "neutral",
  user: "neutral",
  device: "warning",
  link: "warning",
};
